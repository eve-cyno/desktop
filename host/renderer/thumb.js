// The host's own page for one thumbnail slot. It is never a plugin page and its pixels never leave this process.
//   mode=capture (Linux): shows the window as a getDisplayMedia video. The host answers the capture request (main process).
//   mode=input (Windows): empty and transparent: DWM paints the window below, this page only catches the pointer.
// It tells the host about pointer events and about whether pixels flow, through thumbApi (preload-thumb.ts).
const mode = new URLSearchParams(location.search).get('mode');
const video = document.getElementById('v');
let stream = null, frames = 0, starting = 0;

const stopTracks = () => {
  if (stream) for (const t of stream.getTracks()) t.stop();
  stream = null;
  video.srcObject = null;
};

// Counts presented frames (requestVideoFrameCallback), for the host's tests.
const tick = () => { frames++; video.requestVideoFrameCallback(tick); };
video.requestVideoFrameCallback(tick);

window.startThumb = async (fps, opacity) => {
  window.setOpacity(opacity);
  if (mode !== 'capture') return;
  const mine = ++starting;
  stopTracks();
  try {
    // The host's display-media handler picks the window; the constraints only say how often to draw.
    const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: fps }, audio: false });
    if (mine !== starting) { for (const t of s.getTracks()) t.stop(); return; } // stopped or restarted meanwhile
    stream = s;
    s.getVideoTracks()[0].addEventListener('ended', () => { if (stream === s) { stopTracks(); thumbApi.state('unavailable'); } });
    video.srcObject = s;
    await video.play();
    if (mine !== starting) return; // stopped or restarted while the video was starting
    thumbApi.state('live');
  } catch (e) {
    if (mine === starting) thumbApi.state('unavailable');
  }
};
window.stopThumb = () => { starting++; stopTracks(); };
window.setOpacity = o => { video.style.opacity = String(o); };
// the window drawn at most 1:1 inside the slot: a box in CSS px relative to the slot, or null for the whole slot. The page itself
// (and so the input area) stays the whole slot.
window.setDraw = b => {
  const st = video.style;
  if (!b) { st.position = st.left = st.top = st.width = st.height = ''; return; }
  st.position = 'absolute'; st.left = `${b.x}px`; st.top = `${b.y}px`; st.width = `${b.width}px`; st.height = `${b.height}px`;
};
window.setFps = async f => {
  const t = stream && stream.getVideoTracks()[0];
  if (t) { try { await t.applyConstraints({ frameRate: f }); } catch (e) { /* the old rate stays */ } }
};
// Test builds only (the host calls them through executeJavaScript).
window.thumbTestState = () => ({
  videoWidth: video.videoWidth, videoHeight: video.videoHeight, frames, tracks: stream ? stream.getTracks().filter(t => t.readyState === 'live').length : 0,
  drawn: { x: video.offsetLeft, y: video.offsetTop, width: video.offsetWidth, height: video.offsetHeight },
});
// The capture track ends as it does when its source goes away: stopped, then `ended`, which the page reports as unavailable.
window.thumbTestEndTrack = () => {
  const t = stream && stream.getVideoTracks()[0];
  if (!t) return false;
  t.stop();
  t.dispatchEvent(new Event('ended'));
  return true;
};

const send = (type, e) => {
  const m = {
    type, button: type === 'move' || type === 'enter' || type === 'leave' || type === 'wheel' ? -1 : e.button, buttons: e.buttons,
    x: e.clientX, y: e.clientY, screenX: e.screenX, screenY: e.screenY, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey,
  };
  if (type === 'wheel') m.deltaY = e.deltaY;
  thumbApi.pointer(m);
};
addEventListener('pointerdown', e => { try { document.body.setPointerCapture(e.pointerId); } catch (x) { /* no capture: moves stop at the edge */ } send('down', e); });
addEventListener('pointerup', e => { try { document.body.releasePointerCapture(e.pointerId); } catch (x) { /* not captured */ } send('up', e); });
addEventListener('pointermove', e => send('move', e));
// enter and leave do not bubble: they are heard on the root element
document.documentElement.addEventListener('pointerenter', e => send('enter', e));
document.documentElement.addEventListener('pointerleave', e => send('leave', e));
addEventListener('wheel', e => { e.preventDefault(); send('wheel', e); }, { passive: false });
addEventListener('contextmenu', e => e.preventDefault());
