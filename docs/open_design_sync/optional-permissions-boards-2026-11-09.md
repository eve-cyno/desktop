# Optional permissions: boards (2026-11-09)

Design boards for optional plugin permissions. This note only documents the boards.

- Date: 2026-11-09.
- Snapshot: `desktop-host-optional-permissions-html-2026-11-09.html`.
- No rule is added to `desktop-host.css`. The page has one board-only `<style id="op-board-themes">` block, which is not ported. It lets the Latte boards draw `.chip`, `.tile`, `.fh`, `.pv`, `.slab`, `.tog`, `.scrim` and `.pbox` through the role tokens that the app's `desktop-host.css` already uses.

## Frames

Dark, 1280x800 unless noted:

1. `op-1` Permission prompt, optional items, before scrolling. Fit manager's first start: the required rows as today, then one row per optional item with the Optional tag and a switch, on by default. The review gate stays ("Review all to allow").
2. `op-1b` Permission prompt, optional items, after scrolling. The four optional rows are in the host's line order: skills, implants, images.evetech.net, the clipboard. The summary ends with "4 optional".
3. `op-3` Permission prompt, an optional switch off. The images.evetech.net switch is off and its icon dims. The summary reads "3 of 4 optional" and the button reads "Allow with 1 off".
4. `op-2` Permission prompt, update, only optional items new. Fit manager 0.2.0 adds skills and implants. The lead reads "Only what is new is listed. It runs without them." The buttons are "Not now" and "Allow".
5. `op-4` Settings, Privacy, optional permissions. Each optional item gets one row under the row of its kind: the item, the Optional tag and "Allowed" or "Off", and a switch. The slab line "<Plugin> runs without the permissions that are off." shows while any is off.
6. `op-4b` Settings, Privacy, optional rows (1280x720). The rows alone: allowed; off; an optional host off; hovered (no Revoke); the clipboard off; the clipboard allowed (the watch switch keeps its own row); a required row revoked, which still names its host above "Revoked by you"; the line after a switch was turned on or off.
7. `op-5` Permission prompt, the plugin asks now (`permissions.request`). The title is "Fit manager asks for your implants". The row has the Optional tag and no switch, because one item is answered by the buttons. A note reads "Allow restarts Fit manager's page to use the new permission. Not now changes nothing." The buttons are "Not now" and "Allow".

Light (Latte): frames 2, 3, 4, 5 and 7 again, under `pkg:catppuccin-themes/latte`.

Narrow, 960x600: frame 1 before scrolling, frame 3, frame 4, frame 5 and frame 7.

## Rules the boards set

- Allow says how many switches are off: "Allow with 1 off", "Allow with 2 off". "Allow for selected characters only" keeps its words. Deny still refuses everything.
- When an update asks only for optional items, "Not now" and "Allow" replace "Don't allow", "Keep <version>" and "Allow update". This also applies to a staged Marketplace update. Not now runs the plugin without the new items and does not ask again. If every switch is off, Allow dims.
- Install and first-start lead: "Read the whole list. Allow unlocks at the end. It runs without the optional ones." (gated), or "Review what it can see. It runs without the optional ones." (plain).
- Optional row titles are written in the host's own words, one item per row. An ESI row uses its scope label ("Read your skills") and shows the scope id in mono. A server row reads "Contact <host>". A clipboard row reads "Read the clipboard when you turn it on".
- `permissions.request` item words in the title: an ESI scope gives what it reads ("your implants"); a server gives its host name; then "the clipboard" and "notifications". Several items give "<n> permissions", and each row gets its own switch.
- Privacy: turning a switch on asks first in the permission prompt, as Allow does today. Turning a switch off asks nothing. Either way the plugin's page restarts.
- Privacy, revoked required rows: the row keeps its item named (the host, or the permission labels) and shows "Revoked by you" on a second line, so the user can see what Allow gives back. Today the app replaces the item with the state text; the port changes that.

## Decisions and open points for the build

- Reason field: rejected (2026-11-09). `permissions.optional` carries no reason for each item, and rows keep the host's wording only. What an item is for (for example "render and module images") is explained by the plugin in its own view.
- An optional clipboard item has two switches once it is allowed: the permission switch and the existing watch switch, each on its own row (`op-4b`, state 6).
