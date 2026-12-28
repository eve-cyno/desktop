// The slot ring and the hull scale with the editor's centre pane. Pins the rule in static/main.css (design board
// board-ring-scale-2026-11-07.html, group `ring`) and that the view sets no fixed ring size; a revert to a fixed 270px or 300px ring fails here.
// The real layout is asserted in the host mode `fitmanager` (./test.sh --only fitmanager, check FMR-ring).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ROOT } from './boards.js';

const css = readFileSync(join(PLUGIN_ROOT, 'static', 'main.css'), 'utf8');
const view = readFileSync(join(PLUGIN_ROOT, 'src', 'pages', 'editor-view.ts'), 'utf8');
const rule = (sel: string): string[] => [...css.matchAll(/(?:^|\n)([^\n{@/][^\n{]*)\{([^\n}]*)\}/g)].filter((m) => m[1]!.trim() === sel).map((m) => m[2]!);

test('the stage is a size container', () => {
  assert.ok(rule('.fm-stage').some((b) => /(^|;)container:fmst\/size(;|$)/.test(b)), '.fm-stage{container:fmst/size;...}');
});
test('the ring edge is the stage content box, clamped to 160..760 px', () => {
  assert.ok(rule('.fm-ring').some((b) => b.includes('--fm-ring:clamp(160px,min(100cqw,100cqh),760px)')), '.fm-ring{--fm-ring:clamp(160px,min(100cqw,100cqh),760px)}');
});
test('the last --fm-ring declaration on .fm-ring is the container rule, and the ring is as wide and high as the variable', () => {
  const decl = rule('.fm-ring').flatMap((b) => b.split(';')).filter((d) => d.startsWith('--fm-ring:'));
  assert.ok(decl.at(-1)!.includes('cqw'), `the last --fm-ring is ${decl.at(-1)}`);
  assert.ok(rule('.fm-ring').some((b) => b.includes('width:var(--fm-ring)') && b.includes('height:var(--fm-ring)')));
});
test('slot marker, tier letter, charge box and tier label keep a floor and a ceiling', () => {
  assert.ok(rule('.fm-slot').some((b) => /font-size:clamp\(9px,[^;]*\.032[^;]*,14px\)/.test(b)));
  assert.ok(rule('.fm-slot::after').some((b) => /font-size:clamp\(7px,[^;]*,11px\)/.test(b)));
  assert.ok(rule('.fm-chg').some((b) => /width:clamp\(8px,[^;]*,16px\)/.test(b) && /height:clamp\(8px,[^;]*,16px\)/.test(b)));
  assert.ok(rule('.fm-tier-l').some((b) => /font-size:clamp\(8px,[^;]*,13px\)/.test(b)));
});
test('the page fills the view: html and body are 100 % high, hidden overflow, no body margin (else .fm grew with its content and the ring and the Why panel sat below the fold)', () => {
  assert.ok(rule('html,body').some((b) => /(^|;)height:100%(;|$)/.test(b) && /(^|;)overflow:hidden(;|$)/.test(b)));
  assert.ok(rule('body').some((b) => /(^|;)margin:0(;|$)/.test(b)));
});
test('the list goes under the ring by the BODY box (a Why panel under the body must not flip it), never by the whole editor', () => {
  assert.ok(rule('.fm-ed-bw').some((b) => /container:fmb\/size/.test(b)));
  assert.ok(/@container fmb \(max-aspect-ratio:43\/50\)\{\.fm-ed-b:not\(\.is-list\)\{grid-template-columns:minmax\(0,1fr\)/.test(css));
  assert.equal(/@container fmed \(max-aspect-ratio/.test(css), false, 'the editor-wide aspect query is gone');
  // The 540px stacking exists only in the narrow (single-column) layout, nested in the fm query; a desktop window of 917..1174px must not hit it.
  assert.ok(/@container fm \(max-width:899px\)\{@container fmb \(max-width:540px\)\{/.test(css));
  assert.equal(/\n@container fmb \(max-width:540px\)/.test(css), false);
});
test('a ring slot and its row light together; the overheat bar sits under the ring and does not wrap', () => {
  assert.ok(rule('.fm-slot:focus-visible,.fm-slot.is-hot').length > 0);
  assert.ok(rule('.fm-slr.is-hot').some((b) => /box-shadow:inset 0 0 0 1px var\(--fm-own\)/.test(b)));
  assert.ok(rule('.fm-ohbar').some((b) => /width:max-content/.test(b) && /top:min\(calc\(50% - 4px \+ clamp\(160px,min\(100cqw,100cqh\),760px\) \/ 2\)/.test(b)));
  assert.ok(rule('.fm-ohbar>span').some((b) => /white-space:nowrap/.test(b)));
  assert.ok(rule('.fm-tier-l[data-tier="r"]').length > 0);
});
test('at a small stage the tier letter goes and the "!" mark shrinks', () => {
  assert.ok(/@container fmst \(max-width:240px\)\{\.fm-slot::after\{display:none\}/.test(css));
  assert.ok(/@container fmst \(max-height:240px\)\{\.fm-slot::after\{display:none\}/.test(css));
});
test('the view sets no ring size of its own', () => {
  assert.equal(/--fm-ring/.test(view), false);
  assert.equal(/\b\d+px['"`]/.test(/buildRing[\s\S]*?const ring = [^\n]*/.exec(view)?.[0] ?? ''), false);
});
test('second review: the body keeps a floor, the editor children shrink, the narrow bar is anchored by its own specificity, the tips and the dot track are placed', () => {
  assert.ok(rule('.fm-ed-bw').some((b) => /min-height:260px/.test(b)));
  assert.ok(rule('.fm-ed>.fm-mb').some((b) => /(^|;)min-height:0(;|$)/.test(b)));
  assert.ok(rule('.fm-ed>.fm-scroll').some((b) => /flex:0 1 auto/.test(b)));
  assert.ok(/@container fm \(max-width:899px\)\{[^\n]*\.fm-stage>\.fm-ohbar\{top:auto;bottom:8px\}/.test(css), 'the narrow bar rule outranks .fm-ohbar');
  assert.ok(rule('.fm-slr>.fm-sli').some((b) => /width:34px/.test(b)));
  assert.ok(rule('.fm-slot.is-bad').some((b) => /z-index:1/.test(b)));
  assert.ok(rule('.fm-slot-nm').some((b) => /width:max-content/.test(b) && /white-space:normal/.test(b) && /max-width:70cqw/.test(b)));
  assert.ok(rule('.fm-ring-cap').some((b) => /transparent 0 58%,#000 58\.4% 60\.6%/.test(b)), 'the dot track sits at .58-.61 of the half edge, clear of the slots');
  assert.ok(/@container fmst \(max-width:300px\)\{\.fm-ohbar>span\{font-size:0\}/.test(css), 'the word goes at a narrow stage');
});
test('the desktop side list keeps its left border; the list under the ring has the top one', () => {
  assert.ok(rule('.fm-sl').some((b) => /border-left:1px solid var\(--fm-line\)/.test(b)));
  assert.ok(rule('.fm-ed-b.is-list .fm-sl').some((b) => /border-left:0/.test(b)));
});
