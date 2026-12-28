# Proton start gate (Linux)

Run 2026-10-18 at a Linux desktop, reading logs and window properties. The
question is whether the current Linux OS layer (X11 through XWayland, forced by the AppImage launcher) works
with EVE clients under Proton before the overlay work builds on it. No character names are recorded; counts only.

## Environment

- CachyOS, kernel 7.2.10, KDE Plasma / KWin 6.8.0, Wayland session (`XDG_SESSION_TYPE=wayland`, XWayland `:0`),
  one monitor, 2304x1440.
- EVE through Steam with `proton_experimental` (prefix version 11.0-100), two clients logged in, docked.
- App: `host/release/EVE-Cyno.AppImage` (X11 forced by the launcher wrapper), run with
  `CYNOD_DATA_DIR` and `EVECYNO_TEST_USER_DATA` pointed at a scratch `tmp/`.
- KWin "Legacy X11 app support" is at its default (`XwaylandEavesdrops` unset).

## Results

| Check | Result |
|-------|--------|
| `cynod windows list` | Both clients listed. WM_CLASS `steam_app_8500`, windowed size 2304x1418 at +4+30. Fullscreen and Fixed Window clients carry `_NET_WM_STATE_FULLSCREEN`; an unfocused fullscreen client is also `_NET_WM_STATE_HIDDEN`. |
| Dock thumbnails | Visible and live: they follow camera movement in the client. The fullscreen client's own thumbnail could not be watched on one monitor; nothing wrong was seen. |
| Ctrl+Shift+F9, windowed | One switch per press. A ~2 s hold switches once. |
| Ctrl+Shift+F9, one client fullscreen | One switch per press and per hold. Switching to a fullscreen client is slow to show the picture (Proton/EVE restore, not the app). |
| Ctrl+Shift+F9 with Dolphin (Wayland-native) focused | Works. All 16 switches in the log came through the X11 grab; none through the portal. KWin's default lets XWayland clients see modifier + function-key combinations. |
| Portal hotkey | Registered the `cycle` action, but no trigger was assigned and cynod logged `App info not found for 'dev.evecyno.desktop'` (no `.desktop` file is installed for that app ID). |
| `--overlay`, Fixed Window client | Visible above the client and click-through. |
| `--overlay`, fullscreen client | Visible above the client and click-through. |
| Gamelog | Root found in the Proton prefix: `~/.steam/steam/steamapps/compatdata/8500/pfx/drive_c/users/steamuser/Documents/EVE/logs` (5 Gamelogs files, 4 from today). `cynod logs chars` lists 2 characters, both last seen today, both `authorised=false` (no SSO in this run). |

## Verdict

**PASS.** The overlay work can build on the current Linux OS layer: X11 window list and thumbnails, X11 hotkeys, an
always-on-top click-through overlay over borderless and fullscreen Proton clients, and gamelog discovery in the
Proton prefix. Neither planned fallback (PipeWire portal capture, portal-only hotkeys) is needed now.

## Findings for the overlay work

1. `--overlay` also opens the main "EVE-Cyno" window, which takes focus from the EVE client. An overlay mode must not
   open or focus the main window (`showInactive`, `focusable: false`).
2. The overlay window has no `_NET_WM_STATE_ABOVE` in X11, yet KWin kept it above both clients. Set the state
   explicitly so it does not depend on KWin's stacking.
3. The `--hotkeys` mode prints the target character's name to stdout on every switch. Log a window id or a counter.
4. The portal fallback needs an installed `.desktop` file for the app ID `dev.evecyno.desktop`, or it registers with no
   trigger. Today the X11 grab carries everything; a user who sets KWin's legacy X11 support to "never" would have no
   hotkeys while a Wayland app is focused.
5. Requirement (2026-10-18): thumbnails become one overlay window per client, each placed anywhere and
   remembered, with EVE-O Preview feature parity (per-character hotkeys, cycle order and the rest).
