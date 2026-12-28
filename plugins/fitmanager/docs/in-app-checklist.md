# Fit manager: in-app checks that Node cannot show

Every item is **not verified**: no run in the real app (Windows or Linux host, real sandbox, real IndexedDB) has been done yet. Node numbers (fake DOM, fake IndexedDB, fake engine) come from `scripts/bench.mjs`; they do not replace these checks.

How to run: build the default variant (`node plugins/fitmanager/scripts/build.mjs`), load `plugins/fitmanager/dist/dev.evecyno.fitmanager/` through the app's developer-folder route, open the Fit manager window. The shipped build has no stand-in store and no fake engine, so the library and numbers checks need a host store and engine; use a `--dev` build (never shipped) only for the seeded-library checks, and delete it afterwards.

Record for each item: date, host OS and version, app version, result, number if timed.

## 1. Real IndexedDB at 20,000 fits

Seed 5,000 and 20,000 synthetic fits (the generator is `test/bench/perfrig.ts`, `syntheticEntries`; seed in chunks of 100 as the importer does). Time with the page's own console or the Performance panel.

| # | Check | Budget | Status |
|---|---|---|---|
| 1.1 | Seed time for 5,000 and 20,000 fits, chunks of 100 | none specified | not verified |
| 1.2 | Open the window with 20,000 fits: time to the first tree paint | none specified | not verified |
| 1.3 | Expand a 20,000-row collection: time until the first rows show | none specified | not verified |
| 1.4 | Scroll the 20,000-row list with the scrollbar and the wheel: frame rate, dropped frames, row elements alive (about 40) | 60 frames a second; about 40 rows in the DOM | not verified |
| 1.5 | Type a two-word search in the search box: time to the first results | 100 ms | not verified |
| 1.6 | `designCounts` for a 500-fit import against 20,000 stored fits | none specified | not verified |
| 1.7 | Import of 900 fits (the real engine, real store): total time, progress shown, Cancel works | 10 s with progress, cancellable | not verified |
| 1.8 | Page memory at 20,000 rows (Task Manager or the devtools memory snapshot) | 150 MB | not verified |
| 1.9 | Library backup at 1,500 and 5,000 fits: the index file is over 1 MiB above about 1,700 fits (Node finding), so the backup fails with the too-large message; confirm what the user sees | none specified | not verified |
| 1.10 | Reopen the window after a restart: the 20,000 fits are still there; counts match | none specified | not verified |

## 2. Paste in the sandbox

| # | Check | Status |
|---|---|---|
| 2.1 | Ctrl+V with focus outside a text field (on a tree row) opens Import with the clipboard text: the sandbox delivers a DOM `paste` event with `clipboardData` | not verified |
| 2.2 | Ctrl+V inside the search box and inside a text input pastes into the field and does not open Import | not verified |
| 2.3 | The Paste button in Import works even if 2.1 fails (the always-working path) | not verified |
| 2.4 | Paste of a 40-fit doctrine text and of text over 1 MiB (the too-large message) | not verified |

## 3. Clipboard copy (hidden textarea)

| # | Check | Status |
|---|---|---|
| 3.1 | Copy EFT from the row menu and from the editor: the hidden textarea route puts the text on the system clipboard; paste it into a text editor and into the EVE client import | not verified |
| 3.2 | Copy attribution on a community fit | not verified |
| 3.3 | Copy still works with the window not focused first-click, and leaves no visible flicker or scroll jump | not verified |
| 3.4 | The textarea is removed after the copy (no leftover node, focus returns to the opener) | not verified |

## 4. FC disclaimer

The host does not show the Fenris Creations disclaimer on plugin pages, so the plugin draws it itself (board-legal-2026-11-10): a `.fm-legal` footer, the last child of the window, under the status lines, in every layout. Text: `EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.`

| # | Check | Status |
|---|---|---|
| 4.1 | The disclaimer is visible on the Fit manager window (host chrome or footer), in every layout | not verified |
| 4.2 | The footer reads as the host About text and stays at the bottom in the five board layouts (wide, narrow, very narrow, compact, no status line) | not verified |

## 5. Layouts

Check with the real window resized, at light and dark theme, at 100% and 150% system scale.

| # | Check | Status |
|---|---|---|
| 5.1 | Wide: tree, editor and rail side by side; nothing clipped; row height 26 px | not verified |
| 5.2 | Narrow: the tree becomes a drawer behind the drawer button; Escape closes it; focus returns to the button | not verified |
| 5.3 | Very narrow: panel tabs replace the columns; each tab reachable by keyboard | not verified |
| 5.4 | Compact: row height 21 px; the windowed list reads `--fm-row` correctly (no blank gap, no overlap while scrolling) | not verified |
| 5.5 | F6 cycles tree, editor, rail and compare in each layout; the focus ring is visible (`:focus-visible`) | not verified |
| 5.6 | Screen reader: tree announces level, set size and position; the polite summary after an edit is read once | not verified |

## 6. One real character's ESI fittings read

Needs a real character grant through the developer folder. No other character is used.

| # | Check | Status |
|---|---|---|
| 6.1 | Grant one character; the Characters root shows it with its fitting count after a refresh | not verified |
| 6.2 | The fits match the in-game fittings list (names, hulls, module counts) | not verified |
| 6.3 | A second refresh sends a conditional request (304 or Last-Modified/Etag honoured) and does not duplicate rows | not verified |
| 6.4 | Revoke the grant: the character's rows disappear and no character id or name remains in any stored row of the library (see FM-revoke) | not verified |
| 6.5 | Offline start: cached fittings show with the offline note; no console error | not verified |

## 7. AI hub and ask field (real host, real providers)

Needs AI Chat installed with a working AI provider, one real character with skills access.

| # | Check | Status |
|---|---|---|
| 7.1 | On a profile that ran build 0.1.0: the next start shows one update review for the Fit manager and one for AI Chat; Allow keeps libraries and settings | not verified |
| 7.2 | Deny of the services part of that review: the Fit manager keeps running, no ask field is drawn | not verified |
| 7.3 | Settings > Privacy shows a Services row for the Fit manager naming AI Chat; Revoke asks first and removes the ask field; Allow brings it back | not verified |
| 7.4 | Ask about two checked fits with each real provider (Ollama, a cloud key; Claude Code is 7.10 to 7.12): steps show, proposals reach the dock with engine numbers, Cancel keeps arrived proposals | not verified |
| 7.5 | Ask as an unshared character: the share question appears first; "Ask without them" sends All skills V; nothing is sent before the choice | not verified |
| 7.6 | Close the Fit window with a share active, reopen: the character is not shared; closing to the tray keeps it | not verified |
| 7.7 | Close the Fit window during an ask (not Claude Code; 7.12 covers it): the ask ends with a refusal at its next character call, not a hang | not verified |
| 7.8 | In AI Chat's own chat after a character result: Claude Code is refused with its notice; reopened conversation shows "Character data is not kept in the history." | not verified |
| 7.9 | Narrow (900 px), very narrow and 400x760: ask bar, the share question, a clarifying question and the dock sheet stay reachable and unclipped, both schemes | not verified |
| 7.10 | With Claude Code as AI Chat's provider: ask about two checked fits with a pilot. Steps show, the clarifying question can be answered with Reply, proposals reach the dock with engine numbers | not verified |
| 7.11 | Same setup: press Cancel during an ask. The field shows the cancelled line, no `claude` process stays (`pgrep -af claude`), a new Ask works | not verified |
| 7.12 | Same setup: close the Fit window during an ask. The ask ends; reopened, the Fit window shows the failed message or no ask, and no `claude` process stays | not verified |
| 7.13 | Same setup: press Ask twice quickly. Only one ask runs and the field stays usable | not verified |
| 7.14 | Same setup: when AI Chat asks a question, press Reply twice quickly (or Reply, then Enter). Reply and Go on without an answer grey out until the reply is sent, one reply goes, and the ask goes on | not verified |
| 7.15 | Same setup: check about 40 fits, ask for a comparison of their DPS and EHP. The step line reads "Checking N fits" (N at most 50), an answer arrives within about 3 turns, and the host log shows `service: fit tool=fit_evaluate_many ...` and `ai:` lines with `blocks=` | not verified |
