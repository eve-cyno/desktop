/** A test expression for the host page: the controls of `.main` that cross the left or right edge of the card around them.
 *  A card is the nearest ancestor with a left and a right border; a control with a horizontally scrolling ancestor in between is left out. */
export const CARD_OVERFLOW = `(() => {
  const main = document.querySelector('.main'), out = [];
  for (const e of main.querySelectorAll('.btn, .tag, .inp, .sel, .tog, input')) {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden') continue;
    for (let p = e.parentElement; p && p !== main; p = p.parentElement) {
      const s = getComputedStyle(p);
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && p.scrollWidth > p.clientWidth) break;
      if (!(parseFloat(s.borderLeftWidth) > 0 && parseFloat(s.borderRightWidth) > 0)) continue;
      const c = p.getBoundingClientRect(), by = Math.max(c.left - r.left, r.right - c.right);
      if (by > 0.5) out.push((e.textContent.trim() || e.className || e.tagName).slice(0, 40) + ' out of ' + (p.className || p.tagName) + ' by ' + by.toFixed(1));
      break;
    }
  }
  return out;
})()`;
