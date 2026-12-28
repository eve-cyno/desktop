// The Materials and Tree rows keep their item name. Each row is its own `.in-cols` grid with fixed pixel columns; below the sum of
// those columns, the gaps, the row padding, the table borders and a 140 px name floor, a second `@container` block stacks the row.
// The test parses static/main.css and models the name width, since the fake DOM has no layout engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'static', 'main.css'), 'utf8');
const FLOOR = 140;
// side borders of the table the class sits in: `.in-rows` has a 1px border (2 px both sides); `.in-tree` drops them
const CLASSES = [['in-mt', 2], ['in-mst', 2], ['in-ht', 2], ['in-tr', 0]] as const;

const ruleBody = (sel: string): string => {
  const m = new RegExp(`(?:^|\\n)${sel.replace(/[.[\]]/g, '\\$&')}\\{([^}]*)\\}`).exec(css);
  assert.ok(m, `rule ${sel} is in main.css`);
  return m[1]!;
};
const tracks = (cls: string): { fixed: number; n: number } => {
  const m = new RegExp(`\\.in-cols\\.${cls}\\{grid-template-columns:([^}]*)\\}`).exec(css);
  assert.ok(m, `${cls} grid`);
  const list = m[1]!.replace(/minmax\([^)]*\)/g, 'F').trim().split(/\s+/);
  return { fixed: list.reduce((s, t) => s + (/^(\d+)px$/.exec(t)?.[1] ? Number(/^(\d+)px$/.exec(t)![1]) : 0), 0), n: list.length };
};
const gap = Number(/gap:(\d+)px/.exec(ruleBody('.in-cols'))![1]);
const padX = (() => { const m = /padding:0 (\d+)px/.exec(ruleBody('.in-cols')); assert.ok(m, '.in-cols padding is 0 12px'); return Number(m[1]) * 2; })();

type Block = { max: number; rules: { sel: string[]; decl: string }[] };
const blocks: Block[] = [];
for (let at = css.indexOf('@container (max-width:'); at >= 0; at = css.indexOf('@container (max-width:', at + 1)) {
  const max = Number(/max-width:(\d+)px/.exec(css.slice(at, at + 40))![1]);
  let depth = 0, i = css.indexOf('{', at);
  const start = i + 1;
  for (; i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) break; }
  const rules = [...css.slice(start, i).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.split(',').map((s) => s.trim()), decl: m[2]! }));
  blocks.push({ max, rules });
}
const stacks = (b: Block, cls: string): boolean => {
  const sel = (s: string): boolean => b.rules.some((r) => r.sel.includes(s));
  const flex = b.rules.some((r) => r.sel.includes(`.in-cols.${cls}`) && /display:flex/.test(r.decl) && /flex-wrap:wrap/.test(r.decl));
  const first = b.rules.some((r) => r.sel.includes(`.in-cols.${cls}>:first-child`) && /flex:1 0 100%/.test(r.decl));
  const head = b.rules.some((r) => r.sel.includes(`.in-cols.${cls}.in-head`) && /display:none/.test(r.decl));
  return flex && first && head && sel(`.in-cols.${cls}>[data-l]:not(:first-child)::before`);
};
const breakpoint = (cls: string, borders: number): number => { const t = tracks(cls); return t.fixed + (t.n - 1) * gap + padX + borders + FLOOR; };

/** The width of the item name column at a container inline size W (the content box of #in-root, which holds the tables directly). */
function nameWidth(cls: string, borders: number, W: number): number {
  const stacked = blocks.some((b) => b.max >= W && stacks(b, cls));
  if (stacked) return W - padX - borders;
  const t = tracks(cls);
  return W - padX - borders - t.fixed - (t.n - 1) * gap;
}

test('UX-I-01 the CSS the model reads: .in-cols padding 0 12px, .in-rows 1px border, .in-tree drops its side borders', () => {
  assert.equal(padX, 24);
  assert.match(ruleBody('.in-rows'), /(?:^|;)border:1px solid/);
  assert.match(ruleBody('.in-tree'), /border-left:0/);
  assert.match(ruleBody('.in-tree'), /border-right:0/);
  assert.match(ruleBody('.in'), /container-type:inline-size/);
});

for (const [cls, borders] of CLASSES) {
  test(`UX-I-01 ${cls}: a @container block at or above the name-floor breakpoint stacks the row`, () => {
    const need = breakpoint(cls, borders);
    const found = blocks.filter((b) => stacks(b, cls)).map((b) => b.max);
    assert.ok(found.some((n) => n >= need), `${cls}: stacking blocks ${JSON.stringify(found)}, need one >= ${need}`);
  });
}

const BPS = [...new Set(blocks.map((b) => b.max))];
const WIDTHS = [...new Set([...BPS.flatMap((n) => [n - 1, n, n + 1]), 481, 480, 906, 891, 1226, 358])].sort((a, b) => a - b);

for (const [cls, borders] of CLASSES) {
  test(`UX-I-01 ${cls}: the item name stays at least ${FLOOR}px wide at every breakpoint, the minimum main window and the pop-out minimum`, () => {
    for (const W of WIDTHS) assert.ok(nameWidth(cls, borders, W) >= FLOOR, `${cls} at ${W}px: name ${nameWidth(cls, borders, W)}px`);
  });
}

// The Assumptions drawer hung off its `.in-m1` wrapper (position:absolute, top and bottom 0), so it was as low as the
// wrapper: the setup line and Prices row on Build or buy, nothing on Review. It takes the window height instead, and drops the padding,
// gap and border of the older step drawer, which shares the class name.
test('IND-FIX1 item 1: the Assumptions drawer takes the window height whatever its wrapper holds', () => {
  const decl = new Map(ruleBody('.in-m1 .in-drawer').split(';').map((d) => { const at = d.indexOf(':'); return [d.slice(0, at), d.slice(at + 1)] as const; }));
  assert.equal(decl.get('position'), 'fixed');
  assert.equal(decl.get('top'), '0');
  assert.equal(decl.get('bottom'), '0');
  for (const [prop, value] of [['padding', '0'], ['gap', '0'], ['border-bottom', '0'], ['font-size', 'inherit']] as const) assert.equal(decl.get(prop), value, prop);
  assert.match(ruleBody('.in-m1 .in-drawer .in-db'), /(?:^|;)overflow:auto(?:;|$)/);
});
