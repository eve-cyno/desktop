# Abyss Overlay

An always-on-top list of the NPCs in your Abyssal room, read from your game log: counts, kill order, damage and weak resists. A plugin for the EVE-Cyno desktop app (plugin id `dev.evecyno.abyss`).

The sources import nothing from the app: only types from `@eve-cyno/plugin-api`, and at run time the `eveCyno` global the app injects (read in `src/host.ts` only). There is no vendor step.

Build and test (uses the app's TypeScript):

    node plugins/abyss/scripts/build.mjs
    node --test 'plugins/abyss/build/test/*.test.js'

The installable folder is `plugins/abyss/dist/dev.evecyno.abyss/`: `plugin.json`, `static/**` and the compiled `src/**`. The compiler drops every source comment (`removeComments`). `--release` also writes the Marketplace archive `dist/<id>-<version>.zip` through `scripts/archive.mjs`. `design/`, `tools/` and `test/` never ship.

## Distribution

The app does not ship this plugin: it is an extended first-party plugin (author `EVE-Cyno`), installed and updated from the Marketplace, with no built-in grants. Its version is its own: `plugin.json` `version` and `package.json`, kept equal by hand (`test/manifest.test.ts` checks it).

## Using it (user section)

What it does. A small window above the game lists the NPCs of your current Abyssal room, with counts, a kill order, the damage they deal and their weak resists. It only displays: clicks go through it to the game (except while Move overlay is on), it sends no input to the game, and it plays no sound and shows no notification. The plugin's page in EVE-Cyno (Plugins, Abyss Overlay) holds the settings. The Overlay window section comes first on the page, then Your run, Rooms, Current room, About the numbers and Abyss community.

Permissions and why:

- `gameEvents` (combat, ewar and notice): what your game log says about fights and electronic warfare, and the notices for jumps, docking and undocking, which end a run. It never sees chat or the raw log files.
- `overlays`: the one always-on-top HUD window.
- `hotkeys`: one hotkey to start a new room by hand.

There is no `network`, `services`, `ai`, `account`, `characters`, `esi`, `files`, `notifications`, `clipboard` or window thumbnail permission, and no `background` or `wasm` manifest field.

The names fact. A room is found from the names of NPCs in your log lines. The plugin compares each name with its bundled table of Abyssal NPCs. NPC names that match come from that table and are shown. Names that do not match (players, structures, objects) are dropped at the edge at once and are never kept, shown, logged or sent. It reads no window list, no character name and no character list.

Privacy. The plugin sends nothing out of this computer and writes nothing to the console. Rooms live in memory only and are gone when the page reloads.

Rooms. A new room starts after a combat gap (default 15 s, setting 6 to 60) when the next NPC line is from a type not seen in the previous room; the New room button, or the hotkey if you set one, starts one by hand and wins. The hotkey has no default: on the plugin's page press Record, then the key combination you want (Esc cancels, the x removes it). A run has at most three rooms and lasts at most 20 minutes from its first line: a fourth room (found by itself or started by hand) and a line more than 20 minutes after the run began both start a new run at Room 1. A jump, dock or undock line still ends a run. If a room was split wrongly, the numbering of the next rooms can be off until the run's 20 minutes are over or an end line arrives. Karybdis Tyrannos and Scylla Tyrannos are named characters of the Drifter rooms; they appear as rows (Karybdis with the damage of your picked tier, and with no tier without a damage figure; Scylla as the Drifter cruiser, 40 dps, with the note "web, scram or neut": it has one of a web, a warp scrambler or a neutralizer, and the log does not say which). The game writes both names plain; a real run log confirms that form. The forms with a corporation ticker or a ship, "Name[ABC]" and "Name(Ship)", are accepted as a tolerance only. When the log has lines from NPCs the plugin does not know, the Current room text on the plugin's page says how many, as a number only. Fighters whose name the plugin does not know are only counted, never named. Counts come from the first volley of a room and are a lower bound. Tier and weather are your pick on the plugin's page.

Limits of v1 (the Karybdis tier order is read from the type ids and their damage, which rise together; a cruiser cannot be told from its name, so Scylla shows what all three cruisers share; one run of the game log was checked, three rooms, Windows; Ctrl+A on the overview gave nothing, so there is no overview copy): no clipboard read, no screen reading, no input to the game, no sounds, no survival panel, no run or room timers, no spawn lists, one client's room at a time, English clients only.

Moving the overlay.
- Move overlay (the Overlay window section): press it, drag the overlay where you want it, on any screen, and press Done on the overlay (or Move overlay again, or Done moving) to end it. While it is on, the overlay takes the pointer instead of letting clicks through and shows an edit frame: a "Drag to move" bar with a Done button and a width grip on the edge away from the anchored corner. Dragging the grip sets the width (340 to 560 px). When the drag ends, the new spot is saved as the display, the corner and the offsets, so the typed Position and Offset fields show the same value. Move mode ends by itself after 60 s with no drag, when you switch the overlay off, or when its window closes, and the overlay is click-through again. The button is disabled while the overlay is off or not available. If click-through cannot be restored, the plugin tries again up to four times (after 250, 750 and 2000 ms), then shows an error line in place of the Move help text and keeps the button on Done moving; press it to retry. Ending move mode waits at most 2 s for a position update that has not finished.
- Opacity: 20 to 100 % (default 100). It makes the panel background let the game show through; text, bars and borders stay solid.
- Any display: the overlay can sit on any display, not only the primary one. The corner and offsets are measured from the work area of the display the overlay belongs to. A drag onto another display moves it there.
- The default spot is the top left corner of the primary display (offset 24 and 96 px, width 520 px). A 0.1.1 user who never changed a setting has no stored document, so the overlay moves there once.
- Settings are stored as version 2: they add the display the overlay belongs to (its id and bounds) and the opacity. A version 1 document reads as version 2 on the primary display at 100 % opacity, so nothing moves. The plugin always writes version 2; a 0.1.1 plugin reads version 2 as the defaults.
- A missing monitor: the saved display is matched by id and bounds, then by id, then by bounds. With no match the overlay uses the primary display (else the first) with the same corner and offsets, kept inside its work area. The saved settings are not rewritten, so the overlay returns to its own display the next time it is placed once that display is back.

Window mode. The overlay needs the game in Fixed Window mode (a borderless or fullscreen game hides it on some systems). Not verified on GNOME.

EVE Online and its data are the property of Fenris Creations. EVE-Cyno is non-commercial and not affiliated with Fenris Creations.

Attribution is plain text: a plugin page cannot open a link, so the source (EVE University Wiki, Abyssal Deadspace), the licence name (CC BY-SA 4.0) and both addresses are written out and can be selected and copied.

The Abyss community section names Gustav Mannfred, Abyssal Lurkers, Caldari Joans and Abyss Tracker (run by the EVE Workbench team, with its support page) with their addresses as plain text to select and copy (a plugin page cannot open a link). The plugin makes no request to them, and EVE-Cyno is not affiliated with them.

Wiki-derived advice, weather and family text is adapted from the EVE University Wiki under CC BY-SA 4.0, with the page named in the plugin. The weather lines, the Dark lines and the four family notes were checked against the live wiki on 2026-11-29 (every figure matches; the Leshak note now says the Starving ones do not repair).
