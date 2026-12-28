/**
 * The industry-layout step's checks of single places: the project card name, the Split total row and popover (each amount on one line, the
 * popover inside the pane), the quantity against the price in
 * Review's buy table, the tables that stack with their header line gone, the end label of a time lane with a year, a pilot's cut slot label, the
 * hint of Build or buy that names formulas, and no word of a name split across two lines. JavaScript source, as
 * testmode-layout-rules.ts, whose elements they do not need: each problem is one line of text.
 */
import { J } from './testmode-industry-world';

export type Place = 'cards' | 'manyTargetCards' | 'splitRows' | 'reviewRows' | 'wpxRows' | 'mrRows' | 'slRows' | 'endLabels' | 'slotLabels' | 'hints' | 'names';
export interface PlaceReport { seen: Record<Place, number>; problems: string[] }

/** What a scene must show, so that no check passes on an empty page. */
export const PLACES_OF: Readonly<Record<string, readonly Place[]>> = {
  'projects': ['cards'],
  'projects-planned': ['cards', 'manyTargetCards'],
  'wizard-6': ['endLabels', 'hints'],
  'wizard-6-split': ['splitRows'],
  'wizard-6-lane': ['endLabels', 'hints'],
  'wizard-7': ['reviewRows', 'wpxRows', 'endLabels', 'slotLabels'],
  'project-materials': ['mrRows'],
  'project-slots': ['slRows'],
};

/** Widths at which a scene's places are checked too, beside the step's own: where the end label gets its own line, and a pane under 420 px. */
export const MORE_WIDTHS: Readonly<Record<string, readonly number[]>> = { 'wizard-6': [1200, 400], 'wizard-7': [1200, 400] };

/** The scenes with no name (.in-name) on the page; every other scene must show one, so that the split-word check does not pass on nothing. */
export const NAMELESS: readonly string[] = ['wizard-5', 'project-assist', 'market', 'jobs-failed'];

/** A quantity of the size a capital build buys; every quantity cell of Review takes it in turn (this world's stock keeps its own ones shorter). */
const LONG_QUANTITY = '11,034,731,692';

/** The longest texts of three places, which every such place takes in turn: this world's own ones may be shorter (a finish this year has no year). */
const LONG_DATE = '10 Dec 2027';
/** The usual cut label, and one with a name of 37 characters, the longest the game allows. */
const CUT_SLOTS = ['Pilot 1 \u00b7 3/7 slots', 'Maximiliana Featherstonehaughs Ostrov \u00b7 10/11 slots'];
const LONG_HINTS = ['Buy saves 9.14 M ISK (building needs a formula, 9.25 M ISK)', 'Close call \u00b7 Build saves 131.25 M ISK (4.9 %; 12 formulas to buy counted, 111.25 M ISK)'];

/** The long name of one word too many that every .in-name takes in turn. */
const LONG_NAME = 'Self-Harmonizing Enhancer Stabilizer';

const KIT = String.raw`
  const root = document.querySelector('#in-root');
  const drawn = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  const all = (sel, from = root) => [...from.querySelectorAll(sel)].filter(drawn);
  const range = document.createRange();
  const textRects = (e) => { range.selectNodeContents(e); return [...range.getClientRects()].filter((r) => r.width > 0.5); };
  const textBox = (e) => { range.selectNodeContents(e); return range.getBoundingClientRect(); };
  const box = (e) => e.getBoundingClientRect();
  const seen = { cards: 0, manyTargetCards: 0, splitRows: 0, reviewRows: 0, wpxRows: 0, mrRows: 0, slRows: 0, endLabels: 0, slotLabels: 0, hints: 0, names: 0 };
  const problems = [];
  const bad = (text) => { if (!problems.includes(text) && problems.length < 12) problems.push(text); };
`;

const PLACES = String.raw`
  for (const card of all('[data-t="project-card"]')) {
    const title = card.querySelector('[data-t="card-title"]');
    const who = title.textContent.trim().slice(0, 40);
    seen.cards++;
    if (title.parentElement.classList.contains('in-card-top')) seen.manyTargetCards++;
    if (title.scrollWidth > title.clientWidth + 1) bad('card name is cut: ' + who);
    const lines = new Set(textRects(title).map((r) => Math.round(r.top))).size;
    if (lines > 2) bad('card name is on ' + lines + ' lines: ' + who);
    for (const hook of ['card-qty', 'card-state']) {
      const e = card.querySelector('[data-t="' + hook + '"]');
      if (e && box(e).top < box(title).bottom - 1) bad(hook + ' stands beside the card name: ' + who);
    }
  }
  for (const tot of all('.in-split tr.in-tot')) {
    seen.splitRows++;
    if (getComputedStyle(tot).display !== 'table-row') bad('Split total is not a table row: display ' + getComputedStyle(tot).display);
    const above = tot.previousElementSibling;
    const left = box(tot.cells[0]).left - box(above.cells[0]).left;
    const right = box(tot.cells[tot.cells.length - 1]).right - box(above.cells[above.cells.length - 1]).right;
    if (Math.abs(left) > 1 || Math.abs(right) > 1) bad('Split total does not line up with the row above: left ' + left.toFixed(1) + ' px, right ' + right.toFixed(1) + ' px');
  }
  for (const pop of all('.in-split:has(tr.in-tot)')) {
    const amounts = all('td.in-n', pop);
    // Only the long "not counted" notes squeeze the amount column: without one, the one-line rule below proves nothing.
    if (!all('td', pop).some((td) => td.textContent.endsWith('not counted'))) bad('the Split has no "not counted" row');
    for (const td of amounts) {
      const lines = new Set(textRects(td).map((r) => Math.round(r.top))).size;
      if (lines !== 1) bad('Split amount is on ' + lines + ' lines: ' + td.textContent.trim());
    }
    if (box(pop).left < box(root).left - 1 || box(pop).right > box(root).right + 1) bad('Split popover leaves the pane: ' + Math.round(box(pop).left) + ' to ' + Math.round(box(pop).right) + ' px');
    if (root.scrollWidth > root.clientWidth + 1) bad('the pane scrolls sideways under the Split popover: ' + root.scrollWidth + ' px of ' + root.clientWidth);
  }
  const wide = root.clientWidth;
  const quantities = all('[data-t="review-buy"] [data-l="Quantity"]').map((qty) => { const n = document.createTreeWalker(qty, NodeFilter.SHOW_TEXT).nextNode(); const was = n.data; n.data = LONG; return [n, was]; });
  for (const row of all('[data-t="review-buy"]')) {
    seen.reviewRows++;
    const qty = row.querySelector('[data-l="Quantity"]');
    const number = qty.textContent.trim();
    if (wide <= 730) continue;
    const text = textBox(qty);
    if (text.right > box(qty).right + 1 || text.left < box(qty).left - 1) bad('Review quantity leaves its cell: ' + number);
    const sell = row.querySelector('[data-t="px-sell"]');
    if (sell && drawn(sell) && textBox(sell).left - text.right < 8) bad('Review quantity runs into the price: ' + number + ', ' + Math.round(textBox(sell).left - text.right) + ' px apart');
    const head = row.parentElement.querySelector(':scope > .in-head');
    const off = textBox(head.children[1]).right - text.right;
    if (Math.abs(off) > 2) bad('the QUANTITY header is not over the numbers: ' + off.toFixed(1) + ' px');
  }
  for (const [n, was] of quantities) n.data = was;
  for (const [cls, key, upTo] of [['in-wpx', 'wpxRows', 730], ['in-mr', 'mrRows', 642], ['in-sl', 'slRows', 642]]) {
    for (const row of all('.in-cols.' + cls + ':not(.in-head)')) {
      seen[key]++;
      const cells = [...row.children].filter(drawn);
      const stacked = cells.some((c) => box(c).top >= box(cells[0]).bottom - 1);
      const head = row.parentElement.querySelector(':scope > .in-head');
      if (wide <= upTo && !stacked) bad(cls + ' rows do not stack at ' + wide + ' px');
      if (stacked && head && drawn(head)) bad('header line above stacked ' + cls + ' rows');
    }
  }
  const px = (n) => Math.round(n) + ' px';
  const swap = (n, text, look) => { const was = n.data; n.data = text; look(); n.data = was; };
  const pane = { left: box(root).left, right: box(root).left + root.clientLeft + root.clientWidth };
  for (const tick of all('.in-tick.in-end')) {
    seen.endLabels++;
    const look = () => {
      const t = textBox(tick);
      const text = tick.textContent;
      if (t.left < pane.left - 1 || t.right > pane.right + 1) bad('the lane end label leaves the pane: "' + text + '" ' + px(t.left) + ' to ' + px(t.right) + ' of ' + px(pane.right));
      if (textRects(tick).length !== 1) bad('the lane end label is on more than one line: "' + text + '"');
      for (const other of all('.in-tick', tick.parentElement)) {
        if (other === tick) continue;
        // Their line boxes, not their glyphs: the two lines of the axis are 12 px each and a glyph box is a little higher.
        const o = box(other), e = box(tick);
        if (o.left < e.right && e.left < o.right && o.top < e.bottom - 1 && e.top < o.bottom - 1) bad('the lane end label runs into "' + other.textContent + '": "' + text + '"');
      }
    };
    look();
    swap(tick.firstChild, tick.textContent.replace(/[^\u00b7]*$/, ' ' + DATE), look);
  }
  for (const lab of all('.in-slotl')) {
    seen.slotLabels++;
    const lane = lab.closest('.in-m1');
    const was = lane.getAttribute('data-w');
    // The narrow variant of the group (its label column is smaller) counts at every width where a pane of 420 px can be.
    for (const w of wide <= 440 ? [was, 's'] : [was]) {
      if (w === null) lane.removeAttribute('data-w'); else lane.setAttribute('data-w', w);
      for (const text of SLOTS) swap(lab.firstChild, text, () => {
        const t = textBox(lab);
        const bar = box(lab.nextElementSibling);
        const at = ' (data-w ' + w + '): "' + text + '" ';
        if (t.left < pane.left - 1 || t.right > bar.left) bad('the slot label runs into its bars' + at + 'ends at ' + px(t.right) + ', the bars start at ' + px(bar.left));
        if (lab.scrollWidth > lab.clientWidth + 1 || getComputedStyle(lab).overflow !== 'visible') bad('the slot label is wider than its column or may be cut' + at);
        let next = lab.nextElementSibling;
        while (next && !next.classList.contains('in-slotl')) next = next.nextElementSibling;
        // The boxes of the lines (the label has no fixed height), not of the glyphs, as for the end label.
        if (next && box(lab).bottom > box(next).top + 1) bad('the slot label runs into the next pilot' + at + 'ends at ' + px(box(lab).bottom) + ', the next starts at ' + px(box(next).top));
        if (t.bottom > box(lab).bottom + 3) bad('the slot label leaves its own box' + at);
        const number = /\d+\/\d+/.exec(text);
        range.setStart(lab.firstChild, number.index); range.setEnd(lab.firstChild, number.index + number[0].length);
        if (new Set([...range.getClientRects()].map((q) => Math.round(q.top))).size !== 1) bad('the slot count is split across lines' + at);
      });
    }
    if (was === null) lane.removeAttribute('data-w'); else lane.setAttribute('data-w', was);
  }
  for (const hint of all('.in-bbhint[data-l]')) {
    const words = hint.firstChild;
    if (words.nodeType !== Node.TEXT_NODE) continue;
    seen.hints++;
    const row = hint.closest('.in-cols');
    for (const text of [words.data, ...HINTS]) swap(words, text, () => {
      const t = textBox(hint);
      if (t.left < box(row).left - 1 || t.right > box(row).right + 1) bad('the hint leaves its row: "' + text + '" ' + px(t.left) + ' to ' + px(t.right) + ', the row ends at ' + px(box(row).right));
      for (const c of row.children) {
        if (c === hint || !drawn(c)) continue;
        const o = textBox(c);
        if (o.width > 0 && o.left < t.right - 1 && t.left < o.right - 1 && o.top < t.bottom - 1 && t.top < o.bottom - 1) bad('the hint runs into "' + c.textContent.trim().slice(0, 30) + '": "' + text + '"');
      }
    });
  }
`;

/** A word is what stands between two places a line may break: a space, or after a hyphen, a dash, a slash or a middle dot. A word on two lines is a
 *  fault, unless it alone is wider than the whole line it could have: the row or card around the name, less what stands beside the name. */
const WORDS = String.raw`
  const WORD = /[^\s\-\u2010\u2011\u2013\u2014\/·]+-?/g;
  const inner = (e) => { const s = getComputedStyle(e); return e.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight); };
  const lineFor = (name) => {
    const holder = name.parentElement.closest('.in-cols, .in-card, .in-row') ?? root;
    const beside = name.parentElement.classList.contains('in-item')
      ? [...name.parentElement.children].filter((c) => c !== name && drawn(c)).reduce((sum, c) => sum + box(c).width + 6, 0) : 0;
    return inner(holder) - beside;
  };
  const check = (names, what) => {
    for (const name of names) {
      const walk = document.createTreeWalker(name, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const m of n.data.matchAll(WORD)) {
          range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0.5);
          if (new Set(rects.map((r) => Math.round(r.top))).size < 2) continue;
          const width = rects.reduce((sum, r) => sum + r.width, 0);
          if (width <= lineFor(name)) bad('a word is split across lines (' + what + '): "' + m[0] + '" in ' + (name.closest('[data-t]')?.getAttribute('data-t') ?? name.parentElement.className));
        }
      }
    }
  };
  const names = all('.in-name');
  seen.names = names.length;
  check(names, 'its own name');
  const swapped = names.map((name) => { const n = document.createTreeWalker(name, NodeFilter.SHOW_TEXT).nextNode(); if (!n) return null; const was = n.data; n.data = LONG; return [n, was]; });
  check(names, 'long name');
  for (const x of swapped) if (x) x[0].data = x[1];
`;

/** The places of the page as it is now. */
export const placesJs = (): string => `(() => { const LONG = ${J(LONG_QUANTITY)}, DATE = ${J(LONG_DATE)}, SLOTS = ${J(CUT_SLOTS)}, HINTS = ${J(LONG_HINTS)}; ${KIT} ${PLACES} return { seen, problems }; })()`;
/** The split words of the page as it is now. The long name is put back before this returns. */
export const wordsJs = (): string => `(() => { const LONG = ${J(LONG_NAME)}; ${KIT} ${WORDS} return { seen, problems }; })()`;
