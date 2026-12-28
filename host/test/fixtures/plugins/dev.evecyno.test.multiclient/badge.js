// Counts every pointer event this page receives (window.__badge.events); a click-through overlay receives none.
window.__badge = { events: [] };
for (const t of ['mousedown', 'mouseup', 'mouseenter', 'mouseover', 'mousemove', 'contextmenu', 'wheel', 'click']) {
  document.addEventListener(t, () => { window.__badge.events.push(t); }, true);
}
