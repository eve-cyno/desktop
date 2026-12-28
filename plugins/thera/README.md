# Thera and Turnur connections (dev.evecyno.thera)

A desktop plugin that lists the open wormhole connections from Thera and Turnur, with the jumps from your character and exit markers on the Map plugin.

## Data and attribution

The connections are scouted by EvE-Scout / Signal Cartel (https://www.eve-scout.com/). The plugin never reads EVE-Scout directly: it asks the EVE-Cyno data service (`https://data.eve-cyno.dev`, tool `get_thera_connections`, hub `all`, limit 50) through the host's data API. The service reads only the connection fields; the scout names are never decoded.

The page carries the credit, a hint on how to support EvE-Scout (send ISK in game to the corporation EvE-Scout; EVE-Cyno takes no money for them) and the Fenris Creations line, as plain copyable text, always last.

## Privacy

- The location of your character is read from ESI only when the optional `esi-location.read_location.v1` permission is granted. It is used on this machine to count jumps with the Map plugin and is never sent out. Without it you can type a system.
- No character name appears in a window title, and no request goes anywhere but the data service.
- The page loads no font or other resource from outside the plugin (the host fonts apply).

## Use

- The table lists up to 50 open connections, sorted by jumps from you by default (or by lifetime or system, from the Sort setting), with the hub, space, exit system, jumps from you, exit and hub signatures (click to copy), type, lifetime and the age of the scout's last update. Filters (hub, space, "Fits my ship" with a size) cut the loaded copy and call nothing. The data is asked for at most once in 5 minutes, only while the page is open and visible.
- "Show on map" puts one marker per shown K-space exit on the Map plugin (service `evecyno.map` 1.2 or newer; wormhole exits are not in the Map's data and are left out). The layer is pushed again on every refresh, expires at the earlier of the connection's end and 30 minutes, and is cleared when you switch it off or close the page. Without a Map of 1.2 or newer the button is off and the page says so; everything else keeps working.
- The signature, address and credit lines are plain selectable text. The plugin API has no call to open Settings, so the data-key hint is text, not a link.

## Design divergences

- The board's key state (data key missing or refused) puts a `button.th-link` "Open Settings, Data access" (KEYFIX) in the band's Data item; the plugin renders nothing there, because the plugin API has no call to open Settings. The hint stays as text inside the board's state-error message ("Add a free data key in Settings > AI.").

## Known design gaps (for Claude Design)

- The narrow column layout (560 px and below) is cramped.
- The End-of-life column is too narrow for the longest lifetime text.
- The Refresh button is disabled for the 5-minute floor, so it looks dead while the page is open.
- The state dot colour does not separate ok from stale well enough.
- The header spacing of the band is uneven.
- Some muted text has low contrast in the light scheme.
- "Show on map" has no on-state label in the design (the button only carries aria-pressed).

## Build and test

    node plugins/thera/scripts/build.mjs
    node --test 'plugins/thera/build/test/*.test.js'

The design board `design/plugin-thera-turnur.html` is the source of `static/main.css` (its plugin CSS block, byte for byte) and of every class name and `data-t` hook.
