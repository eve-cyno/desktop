# Multi-client

Live thumbnails of your EVE clients, cycle groups and hotkeys. A plugin for the EVE-Cyno desktop app (plugin id `dev.evecyno.multiclient`).

The sources import nothing from the app: only types from `@eve-cyno/plugin-api`, and at run time the `eveCyno` global the app injects.

Build and test (uses the app's TypeScript):

    node plugins/multiclient/scripts/build.mjs
    node --test 'plugins/multiclient/build/test/*.test.js'

The view's wording and its mapping live in `src/logic/settingstext.ts`; `src/pages/settings-view.ts` is glue over the design board's markup (`static/main.css` and the sprite in `static/main.html` are the board's plugin part, byte for byte; `test/design.test.ts` checks it).

The installable folder is `plugins/multiclient/dist/dev.evecyno.multiclient/`.

## Main page

`src/pages/main.ts` is only the boot: it has no static import and loads `src/pages/start.ts` (which builds `MainApp` and mounts the settings view) by one dynamic import. When a module file is missing or broken (Windows Defender removed `app/hostgroups.js` of 0.4.0 as a false positive, 2026-12-10, and the pane stayed blank), the import fails and the page shows the boot pane of `static/main.html` instead: what failed, the likely cause (an antivirus), what to do (reinstall; allow the file in the antivirus), and the missing files, found by walking the static imports from `start.js`. Once the page runs it also walks the module graphs of the thumbnail and badge pages (`pages/overlay.js`, `pages/badge.js`; 38 reads of local files per start, one at a time): a missing file there shows the pane as "Multi-client is missing files", above the view. A start that throws, or a `MainApp.start()` that rejects, shows the same pane with its own text and the error code, above the view. When `pages/main.js` itself is missing, the pane shows by itself after 5 s (CSS in `main.html`). The boot pane also sets the plugin's tile summary to alert, so the host then shows no second notice for the missing files (the log line is still written). `test/mainboot.test.ts` removes each module file of the real build in turn.

`src/pages/start.ts` starts `MainApp` (`src/app/app.ts`), the brain: `Store` (storage), `OverlaySet` (one overlay per client or login window, at most 32), `Hotkeys` (one `register`, press dispatch) and `Visibility` (hide-all toggle, hide delay). The decisions are in `src/logic/`. Layouts reach the overlay pages as bus `place` messages, never as a main-page `setBounds` batch. The settings view lives in the same page and reads `MainApp` (see the header comment of `app.ts`).

## Using it (user section)

What it does. One live thumbnail window per EVE client (and one per login window), always above the game; click one to bring that client forward. The thumbnails keep their place, size, label, border and opacity per profile. Cycle groups step through some of your clients with Next and Previous hotkeys, one client per press; a hotkey can also activate one character. The settings are the plugin's own page in EVE-Cyno (Settings → Plugins → Multi-client): profiles (up to 16), the look of the thumbnails, characters, cycle groups, statuses, other hotkeys, and Export and Import of your setup.

Permissions and why:

- `windowThumbnails`: lists your EVE windows (a character's name comes with the window) and draws their live picture in the thumbnails.
- `overlays`: the thumbnail windows that sit above the game.
- `hotkeys`: global keys that work while the game has the focus (cycle, activate, minimize all, hide thumbnails).
- `gameEvents`: reads what your game logs say happened (combat, electronic warfare, mining, jump and undock notices) for all characters you play on this computer, to show a status on each thumbnail. It never sees chat or the raw log files, and it cannot send anything out.
- `characters`: lists the character groups you made in EVE-Cyno (Settings > Characters) so they can be cycle groups here; the plugin sees the name and id of the characters you allow, and it cannot send anything out. If you do not allow it in the update prompt, the plugin keeps running without host groups, and you can allow it later with Edit permissions on the Privacy page. Revoking Characters on the Privacy page resets Multi-client: all its profiles, groups, hotkeys and layouts are deleted (export a backup first); only the four general settings (snap, zoom on hover, zoom factor, hide delay) and the remembered spots of character thumbnails stay.
- `notifications`: a desktop notice when a client is tackled, stops mining or stalls. You can turn each one off.
- `files`: Export saves your layout to a file you pick, Import reads one. The plugin sees a dialog's text only, never a path or a file name, and each dialog needs a click on its button. It is given by the install or update permission prompt; without it the Export and Import buttons are off and the page says to reinstall or update.

Linux:

- Under Proton, Wine keeps the mouse pointer grabbed while a client has the focus, so a click on a thumbnail goes to the game. Turn the grab off once: in the EVE prefix's `user.reg` set `"GrabPointer"="N"` (and `"GrabFullscreen"="N"`) under `[Software\\Wine\\X11 Driver]`, with every EVE client closed. Details: docs/user-guide.md, "Playing with EVE-Cyno". Hotkeys work without it.
- F13 to F24 often have no key on a Linux keyboard, so the system may refuse to register them. The page marks such a hotkey with a warning.
- A hotkey does not fire while Ctrl is held unless that exact combination with Ctrl is also set; add both if you hold Ctrl in the game.
- On the desktop portal (GNOME), a hotkey can show "The desktop has not assigned this key yet" until you give it a key in the desktop's shortcut settings.

Statuses. A thumbnail shows one status chip in its name band: an icon and a word, the most urgent status of that client (with "Show status frame" on, a coloured border shows the level instead when the character name is hidden). The Characters table lists the rest in its Status column (point at the chip). The statuses are built from the client's game log, so they work for English game clients only; in another language the lines are not understood and the chip reads "Log not readable" once at least 20 event lines have been seen and fewer than half were understood.

- Tackled (warp scrambled or disrupted), Under attack (incoming damage above the threshold, default 50 HP/s, or any damage from another player; repairs received show beside it), Jammed, Mining stopped (the hold is full, the asteroid is depleted or the target was lost), Mining stalled, Being repaired (remote repairs arrive while Under attack is not showing), Mining, Quiet (no log line for 10 minutes while the client is open) and Log not readable. Each can be switched off in Statuses; the setting is per install, not per profile.
- "Show statuses" (first row of Statuses, on by default) is the master switch: off shows no chip, no coloured border, no status notification and the hotkey "Focus the most urgent client" finds nothing, and the plugin ignores game events (the app's subscription stays, the batches are dropped, and nothing is computed or shown); the Game events permission stays granted, and the thumbnails look as they do without it. Turning it on starts the statuses again from the new log lines.
- Webs, target painters, sensor dampeners and tracking disruptors are not shown: they are not seen in any real log or capture, so the app does not pass them to plugins.
- Hull repair lines have not been seen in a real log. They still count into the number of Being repaired and of Under attack's "rep", so that number can read low when hull repairs arrive; shield and armor repairs are confirmed.
- Mining stalled is a guess, not something the log says. The plugin learns a miner's cycle from its last volleys (after 3 volleys) and calls the miner stalled when no volley has come for the usual cycle plus a tolerance (25 % by default, 10 to 100 % in Statuses) plus the extra wait you set in Statuses (0 to 600 s, default none: the chip shows a few seconds after the cycle and tolerance have passed, because the tolerance is at least 5 s and the log's own delay adds at least 3 s; raise it to ride out unloading). A deliberate stop (you docked, or paused the lasers) looks the same; mute that character in the Characters table when it keeps raising it. When three or more clients stall within seconds of each other, as in a fleet-wide stop, the stalled notifications are skipped (the chips still show).
- A status ranks above the next: Tackled, Under attack, Jammed, Mining stopped, Mining stalled, Being repaired, Mining, Quiet, Log not readable (this last one shows in the Characters table only, never on a thumbnail). A status whose log phrases were never seen in a real log would carry an "Unverified" badge in Statuses and stay off until "Show unverified statuses" is on; every status in this version is verified, so neither shows.
- Hold times (Statuses, between Sensitivity and Notifications; stored as `holdS` in whole seconds in the install's status settings): how long each chip stays shown. Tackled 30 s (10 to 600) and Jammed 20 s (20 to 600) count from the last log line; Under attack 0 s and Being repaired 0 s (0 to 600; 0 ends the chip with its state) count from the last damage line seen while the window was hot and from the last remote repair line; Mining stopped and Mining stalled 600 s (10 to 600) count from the start of the chip. A row is disabled while Show statuses is off or its chip is hidden. Before this setting Tackled lasted a fixed 12 s.
- Notifications (`notifications`): one desktop notice each time a status starts, for each character. On by default for Tackled and Mining stalled; off for Under attack, Jammed, Mining stopped and Being repaired. None for the client in the foreground, none for a muted character (Muted column of the Characters table; its chip stays), and none for a status that is switched off. The app shows at most 3 notices in a burst; the ones beyond the first three are dropped, not delayed, and afterwards at most one notice every 10 seconds is shown.
- Hotkey "Focus the most urgent client" (Other hotkeys, none by default): brings forward the client whose top chip is Tackled, Under attack, Jammed, Mining stopped or Mining stalled, the most urgent first; on a tie, the client that has had its status longest. With no such client it does nothing. The chip needs the Game events permission; without it the Statuses section says so and the hotkey does nothing.

Status looks. Where a thumbnail shows its status is the `look` setting of the profile (Thumbnails section of the page), switched live and kept per profile; new profiles and profiles saved before this setting use Chip. Export and Import carry it with the rest of the profile (a file without it imports as Chip).

- Chip (default): the chip sits in the name band, as described above. It shows only while the band is shown, the label is on and the client is live.
- Strip: the name band is always shown and is shared by the name and the status segment (a "+N" counts the other statuses), also with the label off. The picture shrinks by that one band and stays stretched, as it does today. On the smallest thumbnail (192x108) with a very large label the band is capped so that the picture slot never drops below 16x9; with the profile limits the cap never binds.
- Badges: the thumbnail draws no chip. The corner badges are drawn on the frame layer (below) above the thumbnail. A click on a badge goes through to the thumbnail below it (focus the client; right-drag and the wheel still resize). At most 32 frame layers stand next to at most 32 thumbnails, so the host cap of 64 overlays never breaks.
- Frame layer: every shown thumbnail (a character's or a login spot's) has one click-through overlay above it, in every look, whatever its status, so the layer is always present while the thumbnail shows and closes with it. It draws the highlight ring of the active client, inset over the picture (the ring's width never changes the picture size), and the status frame (dashed red, dotted amber) when "Show status frame" is on (Statuses, on by default; off keeps the chips and the notifications).
- Chip fallback: where a frame layer cannot open (any refusal by the host; a rate limit is asked again) or its page never answers, the Badges look draws its Chip on that thumbnail instead; the other looks have no ring or frame there. A refused layer is tried again after a status change or a config change (a profile or status settings change), not after a focus switch or a title change.

Every look now carries one extra click-through frame-layer window per shown client, all the time (the highlight ring lives there); Badges draws its chips on the same layer. The Badges card in Settings makes no cost claim. Measured on the real desktop on 2026-11-04 with ten mining clients, the built plugin with Badges used start 389 MB, PSS 371 MB at 20 s and 25.5 % CPU; the Chip run of the fixture plugin used 200 MB, 301 MB and 23.6 % (the two baselines are not comparable). The Badges budget is therefore relaxed: start <= 420 MB, 20 s PSS <= 400 MB, CPU <= 35 %, measured plus a margin and not a design target. Details: docs/platform-notes.md, "Status looks".

No plugin API minor was needed for any look; `packages/plugin-api` is untouched. Badges is verified headless on X11 only (see docs/platform-notes.md, "Status looks"); KDE, Windows and compositor transparency are not checked yet.

Shift plus a letter. The "Use Shift+X / Shift+Z" button on an empty group is only a suggestion: it registers those two keys when you click it, never on its own. A global hotkey is taken from every program, so while the plugin runs, Shift+X and Shift+Z (capital X and Z) no longer reach other programs or the game chat. Prefer a combination with Control or Alt, or an F key.

Read-only states. A profile saved by a newer version of the plugin, or one that cannot be read, is never overwritten: the page is read-only (switching profile and New still work, the way out of it). When the plugin cannot read its storage at all the page says so and shows Retry, which reads it again. Delete is off on the last profile.

Backup. Export writes all profiles, layouts, groups and hotkeys (and the character names, so another install can match them) to one JSON file of at most 1 MiB; if everything does not fit, whole per-character layouts and then whole profiles are left out and the page says how many. Import adds the profiles of a file and never replaces yours (at most 16 in all); a character in the file is matched to one of yours by name. A file that is not a layout file, is too large, or comes from a newer version of the plugin is refused and nothing changes.

## Moving to its own repo

While the plugin lives in the app repo, its build reaches into it. In a standalone repo these change:

- `tsconfig.json` `paths`: drop the entry for `@eve-cyno/plugin-api` and depend on the npm package instead.
- `tsconfig.json` `typeRoots`: drop the pointer into `host/node_modules/@types`; use the repo's own `@types/node`.
- `tsconfig.json` `rootDir`: `../..` exists only because the API types resolve outside the plugin; set it to `.`.
- `scripts/build.mjs`: use the repo's own `typescript` instead of `host/node_modules`, and remove the step that lifts `build/plugins/multiclient/{src,test}` to `build/` (the output is already at `build/`).
- `test.sh` / `test.ps1` steps move to the new repo's CI.
