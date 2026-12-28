# Host confirmation for ESI writes: design boards (2026-11-13)

Design of 2026-11-13. This note only documents the boards.

## What the boards draw

- Host-owned dialog "Save to game" / "Delete from game". Lead: "{plugin} wants to save this fitting to {character}:" (delete: "... delete this fitting from ..."). Buttons Cancel and Save to game; for a replace the confirm reads "Save and delete old"; for a delete, Delete. Line "Then deletes '{old}' from {character}." above the list.
- Text from the plugin: the plugin name, fitting name and description are set as textContent, with bidi and control characters stripped. The character name is the vault's, never plugin text. EVE-Cyno names the ship and every line.
- Source line: save and replace "EVE-Cyno named the ship and every line. The name and description come from {plugin}."; delete "EVE-Cyno read this fitting from the game."
- No plugin box (pbox): the plugin is named in the lead, the source line and the window title.
- Default focus is Cancel (focus ring drawn). A press on the confirm button counts only after ARM_MS 500; window focus and every state change re-arm.
- Disarmed look: the confirm button is dimmed (.btn.dis). Port rules: keep aria-disabled=true and data-armed=false; keep the button in the tab ring (not tabIndex -1, not native disabled); ignore Enter and Space through armedAt; no countdown; Cancel never dims.
- The dialog closes on every result and returns it. No error, success or needs-scope state, no Try again, no Open Characters. Fit shows its own sign-in and result texts; a half-done replace (saved, delete failed) closes as saved and Fit offers to delete the old one.
- Lines are ESI items: a module x N counts N, a drone or cargo row counts 1. Description is clamped to 2 lines and its full text is the first list row; the list keeps at least 5 rows. Dialog height in the main window: min(548, scrim - 32), 534 at 960x600.
- New host CSS: `.ew-slot` and `.ew-line` only.
- Placement (2026-11-13; it replaces the open-questions slab of the first board, which said the main window only): drawn in the main window, or in the plugin's own pop-out when the request comes from there (under 480x400 a small notice instead).
- Escape is Cancel (2026-11-13): a confirmation, not a consent; nothing in the Saving state. A click outside does nothing.
- Width (2026-11-13): 680 px as drawn for the 960x600 main window, narrower only in a window too small for it.

## States

Save new, replace, delete, long fit (159 lines), saving, small pop-out notice, main window 960x600, longest texts, disarmed. Each has a light (Latte) twin with the suffix -l.

## Source and Fit board

Board `desktop-host-esi-write-html-2026-11-13.html`, then a second pass of the same day, snapshot `desktop-host-esi-write-html-2026-11-13-b.html`.

The second pass added to the boards: the replace line "Then deletes ‘{old}’ ({ship}) from {character}." (short form when the old ship is unknown); a Name row "(only invisible characters)" (save and delete, each with a Latte twin); the slot headings Subsystems, Services, Fighters, Other and merged same-name lines with a summed count; the placement text of the open-questions slab (main window, or the plugin's own pop-out when the request comes from there; main window shown when main is closed and the plugin has no pop-out; never another plugin's window; under 480x400 the notice); a Keys row (Escape is Cancel, nothing in Saving; a click outside does nothing; 680 px at 960x600, already drawn). The decisions above are all on the board of the second pass. The Fit board `plugins/fitmanager/design/board-save-2026-11-03.html` has copy-only changes: a new sign-in text, a toast for the unclear result, and the host mock (#host) updated to the final texts. It also has a new section `#place` with (a) Save to game last in the editor toolbar, (b) Delete from game only in the game row menu, (c) the half-done replace with the error appended, the missed-click text for Delete ("Press Delete from game again."), (d) "This fit cannot be prepared for the game." and (e) "Give the fit a name to save it." under the disabled Save. The Delete text, (d) and (e) are marked "board proposal, code follows".
