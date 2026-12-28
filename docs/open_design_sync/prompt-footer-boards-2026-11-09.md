# Prompt footer in a small window: boards (2026-11-09)

Design boards for the footer of the permission, update and runtime prompts in a small window (decisions of 2026-11-09). This note only documents the boards.

## Decisions

Three designs were tried on 2026-11-09. The third one is in force.

1. First: in a 360x240 pop-out the footer of a permission, update or runtime prompt never scrolls away. The footer stays pinned and visible. Only the body and the list scroll, and the list gives way first, down to its 48 px floor. Three buttons were to wrap to two rows (Allow alone on row 1). Measured at 360x240 this did not fit: 31 px too tall, and row 2 (with today's full labels) 96.28 px too wide. 
2. Second (compact layout, pop-outs up to 400 px wide): one footer row with the short labels Deny (no icon), "Allow selected" and Allow, at least 8 px spare. Measured, it fitted only after the end of the list with plain Allow (17.69 px spare at 360). It did not fit before the end of the list ("Review all to allow", 89.63 px over at 360), with a switch off, for an update that asks for characters, or at 320 px. 
3. Final (the fallback), which these boards draw:
   - In windows up to 400 px wide, a footer with three buttons takes TWO rows. Row 1 holds the primary action alone: Allow, "Review to allow", "Allow with 1 off" or "Allow update". Row 2 holds the refusal (Deny, "Don't allow" or "Keep <version>") and "Allow selected". In compact windows Deny has no icon.
   - A footer with two buttons stays ONE row.
   - Short labels keep the full words in their title and aria-label: "Allow selected" keeps "Allow for selected characters only", and the compact gate label "Review to allow" keeps "Review all to allow".
   - While a three-button prompt shows, the pop-out is at least 271 px tall. If the window is smaller, the host grows it, and gives the user's own size back when the prompt closes, unless the user resized the window meanwhile.
   - Windows 480 px wide and up keep today's labels and rows.

## Source

- Snapshot: `desktop-host-prompt-footer-html-2026-11-09.html`.
- No rule is added to `desktop-host.css`. The page links the same stylesheets as the optional permissions page and repeats its board-only `<style id="op-board-themes">` block for the Latte boards. That block is not ported.

## Measurement

Measured on 2026-11-09 in headless Chromium, with the app's own stylesheets (`host/dist/renderer/host`: `tokens.css`, `fonts.css`, `desktop-host.css`, `glue.css`) and the bundled fonts loaded. Latte was measured with `catppuccin-themes.package-draft.css` on the same page. The button widths are the same in dark and Latte, because the buttons use JetBrains Mono in both. The dialog sizes come from `sizeTo` in `host/renderer-src/prompt.ts`: width = window width minus 24 (floor 280, at most 680); compact height = window room minus 32 (floor 120, ceiling 548). The published boards measure the same.

Button widths at 12 px side padding, no icon (36 px tall): Deny 56.67, "Allow selected" 133.31, Allow 64.33, "Review to allow" 140.98, "Review all to allow" 171.64, "Allow with 1 off" 148.64, "Allow update" 117.98, "Not now" 79.66, "Don't allow" 110.33, "Keep 0.1.0" 102.66, "Keep 10.12.3" 117.98 (a Keep label grows by about 7.66 px per character of the version). Today's wide labels at 18 px: Deny with its icon 89.67, "Allow for selected characters only" 298.61, Allow 76.33, "Review all to allow" 183.64.

Heights:

| | 360x240, two buttons | 360x271, three buttons | 400x271, three buttons | 480x320, today | 960x600, today |
|---|---|---|---|---|---|
| Window edge and title bar | 2 + 34 | 2 + 34 | 2 + 34 | 2 + 34 | 2 + 34 |
| Gap above and below the dialog | 20 + 12 | 20 + 12 | 20 + 12 | 20 + 12 | 20 + 12 |
| Dialog | 336x172 | 336x203 | 376x203 | 456x252 | 680x532 |
| Inside its borders | 170 | 201 | 201 | 250 | 530 |
| Header | 34 | 34 | 34 | 34 | 34 |
| Body padding + list borders | 12 + 2 | 12 + 2 | 12 + 2 | 12 + 2 | 12 + 2 |
| Fixed above the list | 0 | 0 | 0 | 0 | 200 |
| Footer | one row: 59 | two rows: 105 | two rows: 105 | three rows: 151 | one row: 59 |
| Needed with the list at 48 | 155 of 170 | 201 of 201 | 201 of 201 | 247 of 250 | 355 of 530 |
| List | 63 | 48 | 48 | 51 | 223 |

At 271 px the dialog's inside is exactly 201 px, and the list sits exactly on its 48 px floor (271 = 2 + 34 + 20 + 203 + 12; 203 = 1 + 34 + 12 + 2 + 48 + 105 + 1). If the 360x240 window did not grow, a three-button prompt would leave the list 17 px, 31 under its floor.

Widths. Spare px = the footer width inside its padding minus the buttons and the gaps. The footer keeps a spacer between the refusal and the allow button, so row 2 has 2 gaps of 10 px. With one gap each value is 10 px better: Deny and Allow selected take 199.98 of 302.

| Row | 360 wide (302) | 400 wide (342) |
|---|---|---|
| Row 1, the primary alone (drawn full width); widest "Allow with 1 off" 148.64 | +153.36 | +193.36 |
| Row 2: Deny + Allow selected (209.98) | +92.02 | +132.02 |
| Row 2: Don't allow + Allow selected (263.64) | +38.36 | +78.36 |
| Row 2: Keep 0.1.0 + Allow selected (255.97) | +46.03 | +86.03 |
| Row 2: Keep 10.12.3 + Allow selected (271.29) | +30.71 | +70.71 |
| Two buttons, one row: Not now + Review to allow (240.64) | +61.36 | +101.36 |
| Two buttons: Don't allow + Review to allow (271.31) | +30.69 | +70.69 |
| Two buttons: Keep 0.1.0 + Review to allow (263.64) | +38.36 | +78.36 |

Every case meets the 8 px rule. A "Keep <version>" label keeps 8 px or more spare on row 2 at 360 for a version of up to 9 characters (Keep 0.1.0 has 46.03 px spare, and each more character takes about 7.66 px). Wide, today's labels: at 480x320 one row needs 494.61 px with Allow (601.92 with "Review all to allow") of 422, so each button takes a full-width row of its own, as the app does today. At 960x600 one row fits: 44.08 px spare with "Review all to allow".

## Frames

Page `desktop-host-prompt-footer.html`. Every 360 px board is drawn dark and under Latte (`-l`):

1. `pf-a`, `pf-a-l`: Pop-out 360x240, update, two buttons on one row. Fit manager 0.2.0 (only optional items new): "Not now" and "Review to allow" (61.36 spare). Two buttons do not grow the window; the list keeps 63 px.
2. `pf-b`, `pf-b-l`: Pop-out 360x271, the plugin asks now with characters, before the end of the list. JF Transport asks for all characters and one server. Row 1: "Review to allow", dimmed. Row 2: Deny and "Allow selected", dimmed. The list is exactly 48 px.
3. `pf-b-end`, `pf-b-end-l`: the same after the end of the list. Row 1 reads Allow; row 2 is lit.
4. `pf-b-grown`, `pf-b-grown-l`: Pop-out 360x240, grown to 271 for the prompt (560x340 board). The user's own 360x240 size is drawn dashed, with a +31 px dimension line. The host gives that size back when the prompt closes, unless the user resized meanwhile.
5. `pf-c`, `pf-c-l`: Pop-out 360x271, first install with optional items. Fit manager's first start asks for all characters, so it has three buttons: "Review to allow" on row 1, Deny and "Allow selected" on row 2.
6. `pf-c-grown`, `pf-c-grown-l`: Pop-out 360x240, first install, grown to 271.
7. `pf-g`: Pop-out 400x271, the compact edge. The dialog is 376x203; row 2 has 132.02 spare.
8. `pf-e`: Pop-out 480x320, wide, unchanged. Today's labels, three full-width rows (151 px footer); the list keeps 51 px.
9. `pf-d`: Main window 960x600, compact dialog, three buttons, unchanged. Today's labels on one row; the list keeps 223 px.
10. `pf-n`: Pixel budget: the tables above drawn as a board.

## Notes for the build

- At 271 px the list has no spare above its floor. Anything that adds height to the dialog in a three-button compact prompt pushes the list under 48 px. Examples are a dimmed button's reason line in the footer, or a header that wraps.
- The update with two buttons ("Not now", "Don't allow" or "Keep <version>" with "Review to allow") does not grow the window. Only three-button prompts do.
- The 400 px edge: the boards draw 400 (compact) and 480 (wide) only. Decided later on 2026-11-09: windows 401 to 479 px wide take the compact footer too; 480 px stays wide (`pf-e`).
- Also decided on 2026-11-09: the aria-label of a short label starts with the visible words, "Allow selected (Allow for selected characters only)" and "Review to allow (Review all to allow)"; the title keeps the full words (WCAG 2.5.3 Label in Name).
