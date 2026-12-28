# Map

New Eden, region and distance maps with gate routes. Other plugins draw markers and routes on it. A plugin for the EVE-Cyno desktop app (plugin id `dev.evecyno.map`).

The sources import nothing from the app: only types from `@eve-cyno/plugin-api`, and at run time the `eveCyno` global the app injects.

Build and test (uses the app's TypeScript):

    node plugins/map/scripts/build.mjs
    node --test 'plugins/map/build/test/*.test.js'

The installable folder is `plugins/map/dist/dev.evecyno.map/`.

Layout: `src/contract/types.ts` (the public types of the service), `src/logic/limits.ts` (`LIMITS` and `STR`, the bounds the schemas in `plugin.json` repeat; `test/contract.test.ts` checks that they agree), `src/host.ts` (the only place that touches the `eveCyno` global), `test/fixtures/samples.json` (params and results the schemas must accept or refuse).

Permissions: the data pack `sde.universe` only. No `network`, no `characters`, no `esi`, no consumed service.

## Using the map

Open Map from Plugins. It shows New Eden from a bundled copy of the EVE static data (the SDE build is shown in the page's data attributes and in the plugin's pack manifest). It works offline from the first start and never uses the network, your characters or ESI.

**Views.** Three views, switched by tabs:

- *New Eden* draws every gate-connected system on one canvas (5228 systems). Click a system to open its region.
- *Regions* shows the regions as a list or as a graph (the *List | Graph* switch at the top; the map remembers the choice, and starts on the list). The graph has one pill per region, roughly where the region lies, with a line between two regions that gates join; a pill's colour is the kind of space most of the region's systems are in (high-sec, low-sec, null-sec). The graph fits the pane; it has no pan or zoom. Pick a region (a row, or a pill by click, Enter or Space) to open the Region view, which fits that region to the pane and draws gates that leave the region as short stubs. The fourth tab carries the name of the open region.
- *Distance* shows the systems within 1 to 10 gate jumps of a centre system (default 5), with the jump count beside each name.

Drag to pan, turn the wheel to zoom around the cursor. Hover a system for a card with its name, security status, region and anything markers say about it; click to pin the card.

**Names.** Names appear once the systems are far enough apart on screen (about 60 px between neighbours). At 900 x 600 and the fit view of New Eden only about 9 of the 65 region labels show; zoom in to read more. This is a known limit of v1, not a fault.

**Search.** The search box finds a system by name as you type (a list of up to 8 matches with security and region; the arrow keys move, Enter or a click picks, Esc closes). The From, To and Avoid boxes of the route panel work the same way. Enter centres the canvas on it and pins its card.

**Routes.** The route panel takes a from and a to system, *fastest* or *safest* (safest stays in high security when a path exists), and an avoid list. The result is listed as jumps with security and drawn as a layer named "Your route". The map answers only gate routes. A route that cannot exist (no gate path, an end in Pochven or a Jove region, an avoid list that cuts the graph, from or to in the avoid list) shows "No route". A route does not pass through Zarzakh (entering it locks you to your entry gate for six hours); it may still start or end there. The route service follows the same rule and your saved avoid list. When the avoid list or the Zarzakh rule makes the route differ from the plain shortest one, Send to EVE sends every jump; past the waypoint limits it sends the destination only, and the game picks its own way.

**Send to EVE.** Under a found route, *Send to EVE* puts the route in the autopilot of the characters you tick (the arrow opens the list: your character groups as chips, then each character; up to 20). With nobody ticked the button opens the list. By default only the destination goes, and the game picks its own path; the switch *Every jump as a waypoint* sends each system of the route instead (at most 50, a longer route goes as its destination and the switch says so). The old waypoints of the character are replaced. A long route takes a while (ESI allows about one waypoint a second after the first 20): the button reads "Sending…". One press is one user gesture for all the characters, through the host method `esi.setWaypoints` (plugin API 1.8.0); each character gets its own line below the button ("sent", "2 of 5 sent, ESI is busy", "needs re-authorisation"). A character that signed in before this feature has to be re-authorised once in Settings, Characters (the plugin asks for `esi-ui.write_waypoint.v1`). The map remembers what it sent each character (system ids and the route form, in its own storage, nothing leaves the machine) and *Use route of* in the panel's header puts that route back in the form. ESI cannot say where a character is headed, so this is what the map sent, not what the game holds. Choice of characters and the switch are remembered.

**Route menu and click shortcuts.** Right-click a system on the map to route and send without the route panel. The menu header shows the system, its security and its region, and a line that says where the route starts ("From Jita · 4 jumps · destination only"; "No start: EVE routes each character from where it is" when you have set none). The entries:

- *Route to X* fills the route panel and draws the route. It sends nothing.
- *Route and send to a character* lists your characters.
- *Route and send to a group* lists your character groups.
- *Route and send to all online* sends to every character with an EVE window open (without the window grant, to all characters).

The game ignores a route sent to a character that is logged out, so the map never sends to one (with the window grant). An offline character is greyed in the character list with "offline. Log in to send". A group sends to its members that are online ("2 of 3 online"); the toast names the ones left out. A client that runs on another PC has no window here, so the map cannot send to that character. If the window list cannot be read, every character reads online (nothing is blocked, and the Characters box and Regions cards show logged-out characters as online) until the list is read again.

A send uses the panel's settings: the *Every jump as a waypoint* switch decides between the destination alone and each system (at most 50 waypoints; a longer route goes as its destination, and the menu says so). One press can send to at most 20 characters, because the host takes 20 at a time. For more, the toast offers "Send to the other n".

*Keyboard.* On the canvas and in the search box, Shift+F10 or the ContextMenu key opens the menu for the pinned system (with nothing pinned: "Find a system first, then press Shift+F10."). In the menu the arrow keys move, Tab and Shift+Tab step through the entries, Home and End jump to the first and last, typing a letter jumps to the next entry that starts with it, Enter or Space runs the entry, and Escape closes the menu.

*Click shortcuts.* Shift+click draws a route to the system. Ctrl+click sends it to the character you follow. If that character is offline, a toast says so and nothing is sent. Ctrl+Shift+click sends it to all online characters. A click with a modifier never opens a region and never pins a card, and a drag never sends. Settings > Plugins > Map has a switch, *Click shortcuts on the map* (on by default). Off, a click only selects; the right-click menu stays.

*The toast.* The result appears in a toast at the bottom left of the map: what went to whom ("Hophib sent to 3 characters."), with *Details* for each character's line. A success hides after 12 seconds (it stays while the pointer or focus is inside). A partial result or a failure stays until you close it. *Send again* repeats the send to the characters that did not get it. A send needs a press of under about a second: a press held longer shows "The click was held too long. Click again."

*Undo.* *Undo* in the toast sends each character the route the map sent it before. If every character had the same earlier route, one click restores it. If they differ, the toast offers one button per earlier route ("Back to Amarr (2)", "Back to Jita (1)") and names the characters with no earlier map route. A send to more than 20 characters goes out in batches of 20, and Undo covers one batch: the last one sent (pressing "Send to the other n" replaces the Undo of the first 20). What Undo cannot do: ESI cannot read a character's autopilot and has no call to clear a route. Undo restores the last route the map sent, not one you set in the game. *Clear route* in the panel only clears the map.

A send goes to the characters you pick, through EVE's own waypoint call (`esi.setWaypoints`), and nothing else leaves the app. The map has no network permission.

**Jump bridges.** Settings > Plugins > Map has a *Jump bridge network* box: one bridge per line, `C-N4OD --> J5A-IX` (also `->`, `=>` or `<->`; a structure id in front, as in the in-game list, is ignored). Every bridge is drawn on the map as a dashed arc (`--map-jb`) when the view shows both ends. A bridge works both ways, so listing both directions is fine and counts once. Blank lines and lines starting with `#` are ignored; names are not case sensitive; at most 2000 bridges. The route panel has a *Use jump bridges* switch (on by default, remembered): a bridge hop costs one jump, honours the avoid list and *safest*, is marked `JB` in the list ("14 jumps · 2 by bridge") and drawn on the network's arc as a thicker dashed line in the route colour. The panel says "N loaded", and "N lines skipped" (a button: hover it, or press it to list the first five with their line number and reason) for lines it could not use: not a bridge line, unknown system, not drawn on the map, the same system twice, a line longer than 200 characters. The service `route` ignores your bridges unless the caller sends `useJumpBridges: true`.

**What you see first.** The map opens on the last region you viewed; on the first run it opens New Eden. The dots of New Eden are small at the fit view and grow as you zoom in, so neighbouring stars stay apart. "Your region" is the last one you looked at; with a character shown in the Characters tab (and the location permission granted) the map can also follow that character, see Characters below.

**Region links.** In a region view the *Links* button lists the gates that leave the region, grouped by neighbouring region; a click opens that region at its nearest border system, *Back* returns (up to 20 places). Each border link is a dashed line with a "neighbour system / region" label (region only when the map draws no system names); a click opens that region at the system the label names. *Clear route* in the route panel removes the route. Border marks sit over the stage as buttons.

**Characters.** The *Characters* box lists your characters and follows one: its current system is marked on the map (four corner brackets), and the map switches region when the character jumps into another. Panning by hand or a click on a region link pauses following; *Recenter* resumes. *Active* follows whichever character's EVE window is active. The box needs three grants (characters, the location scope `esi-location.read_location.v1`, and the window list); a missing one shows a plain hint "Allow it in Settings, Privacy". Location is read on your machine only, for your own characters only (the followed one every five seconds, the others about once per 45 seconds), and is never part of the `evecyno.map` service: no method returns or accepts a location or a character name (pinned by `test/nonames.test.ts`). The only thing stored is which character you follow.

**Where are my characters.** On the Regions tab each card shows up to three small portraits of your characters that are in that region (the followed one first, then online by name, then offline greyed out), and *+N* for the rest; *+N* opens the Characters box and a portrait follows that character. Characters whose sign-in needs renewing, or who are in a system the map does not draw, show nowhere. The other characters are read slowly (one location call about every 45 seconds in total per pass, one at a time); only the followed one is read every five seconds. The Characters rows show the same 22 px portrait before the name. Portraits come from the host (`characters.portrait`, API 1.7.0); until one arrives, or if it cannot be fetched, the initials show. On the map the same portraits stand at each character's system (24 px, joined to the node by a thin stem; the followed one with the ring, an offline one greyed and dashed at its last system). A group of more than three shows three and *+N*. They are placed above the node first, then below, left, above-right, and keep clear of system names, border marks and other portraits; hover or focus shows the name and the system, a click follows that character. Characters whose system is not in the view have none.

**Layers.** Other plugins draw markers on the map. Each plugin owns one layer, with up to 8 named sub-groups. The Layers list shows each one with show, hide and clear, and a filter by marker kind and tag. A system with a marker gets an orange ring and a count. A marker of kind `hostile` also gets one mark per enemy around the system, from any plugin: a symbol of its ship class when the plugin names the class, a dot when it does not. At most 8 symbols and 24 marks (past that the count carries the number), and only when the map is zoomed in enough for them to stay apart. The card shows the marker's age (`0:24`), kind icon, text and tags. Markers expire (default one hour). Hiding a layer is your choice: it stays hidden when the plugin sends the layer again and after the map is restarted. Which view you were in, hidden layers, filters and the route form are saved.

**Privacy of the bridge list.** A plugin that may call the map service can learn the user's jump bridge network by asking for `route` with `useJumpBridges: true` (the bridge legs are flagged). The setting is the user's own intel; grant the map service only to plugins you trust. The route panel's *Use jump bridges* switch hides nothing from plugins. `setLayer` also reveals bridge pairs: a route hop that is not a gate neighbour is accepted only when it is a loaded bridge, so a plugin can probe pairs by what is accepted. Removing that oracle (accepting any hop) would give up the check that keeps a drawn route connected. The jump bridge pairs are visible in the game, so they are treated as non-secret; the map service is available only to plugins the user granted.

**What the map never does.** It does not read your game or chat, does not show your location, does not send data anywhere, does not store markers (a restart empties every layer) and gives no plugin a way to read what other plugins drew. It has no 3D view. Jump routes are accepted by the service but not drawn yet. Area layers are drawn per system (a soft disc in one of five steps of a heat, cool or diverging scale, with the layer's legend in the layer panel and a row in the hover card); areas of a constellation or a region are accepted and counted in `ignored.areas`, but not drawn yet. Only the bundled data pack is used; Pochven and the Jove regions are in the data (the service answers for them) but are not drawn. Wormhole space is not in the data at all: a wormhole system id is `unknown_system`.

## Service `evecyno.map` 1.2.0

Declare `"services": { "evecyno.map": "^1" }` in your manifest and read the installed version from `host.capabilities().services`. Every object has `additionalProperties: false`. A call is JSON, at most 256 KiB, and a malformed call (schema, a duplicate item id, a ninth sub-layer) fails with `bad_params`. A bad item inside a valid call is skipped and reported, never a failed call. The one exception is `areas`: an area id that is unknown, or a system the map does not draw, is skipped without a report (it is not in `skipped` or `skippedCount`; a Skip kind for areas waits for the next schema minor). No method returns layer content.

Each layer belongs to the calling plugin; `layerId` names a sub-group inside it (at most 8 per consumer). Layers live in the map's memory only. A map restart empties them.

Shared bounds: system id integer 1..99999999; `count` integer 0..9999; `at` and `expiresAt` number 0..8.64e15 (ms since the epoch); `layerId` 1..32 characters; item `id` 1..64; layer `label` 1..40; marker `label` at most 24; `text` and `text2` at most 200; a tag 1..24, at most 8 tags.

### Errors and the cold start

The first call after the map was parked or has not started yet is safe: the host starts the map and holds the call until its handlers exist, and the map answers it once the pack has loaded (a cold start takes about 150 ms). Errors a consumer must handle:

- `unavailable`: the map could not load its data pack (the pack failed to load or decode), or the map is gone while the call was in flight. Retry later; a consumer that gets a result with a new `epoch` resends its layers.
- `timeout`: the map did not answer within 30 s.
- `rate_limited`: more than 20 calls per second from one consumer, or more than 8 calls in flight. A consumer that keeps layers current should send `updateMarkers` deltas (25 markers at 4 calls per second is far inside the limit) rather than a full `setLayer` per change.
- `too_large`: the call is over 256 KiB, or the host's validation of it ran over its time budget.
- `not_found`: the target does not exist: an unknown system id or name, an unknown method (`getLayer` does not exist; layers cannot be read back), or no handler registered when the host's hold time (2 s) ran out.
- `bad_params`: the call is malformed or a value is out of range.

### The epoch rule

Every result carries `epoch`, a string that changes when the map's memory starts empty (an app restart, or the map plugin restarting; hiding the map, or leaving it hidden for hours, does not). A consumer keeps the last `epoch` it saw. If a result has another one, the layers it sent are gone: send them again with `setLayer`. `setLayer` is idempotent (it replaces the sub-layer), so resending is always safe. A layer the user hid stays hidden after a resend, an epoch change and a map restart.

### Hidden maps keep their layers (unless memory runs low)

The map asks to run in the background (`background: true` in `plugin.json`), so the app's idle suspension does not park it while it is hidden. Only when the computer is short of memory does the app suspend the map, after it has been hidden for 30 minutes (`suspendUnderPressure: true`); the next use starts it again, its layers are lost and the `epoch` changes (consumers resend, as after a restart). The app grants Background to its bundled plugins without a question. If the user switches Background off for the map in Privacy, the map is an ordinary plugin again: the memory-pressure suspension above no longer applies to it, and it is never suspended at all, because it always holds a windows subscription. After 30 minutes hidden the map releases only what its drawing needs: the canvas backing store, the offscreen cache, the hit grid, the hover and card state and the timers behind them. The layer store, the saved view state and the expiry keep working: your calls (`setLayer`, `updateMarkers`, `removeMarkers`, `clearLayer`, `route`, `system`, `systemsWithin`) are answered as usual under the **same** `epoch` (`layerKnown` stays `true`), markers still expire at `expiresAt` (1 hour by default, 24 hours at most), and when the map is shown it redraws with everything that has not expired. A consumer does not need to resend after a hidden map; only a changed `epoch` (the app or the plugin restarted) means the layers are gone.

### Data APIs

`eveCyno.data` is this plugin's read-only access to the host-owned SDE universe pack (permission `data: ["sde.universe"]`, available to built-in plugins only). It is a different mechanism from `dataapi`, which is ai-chat's tool-list API; the two share nothing, and the map neither uses nor offers `dataapi`.

### Skip codes

| code | meaning |
| --- | --- |
| `unknown_system` | the system id is not in the universe |
| `not_drawn` | the system exists but the map does not draw it (Pochven, the Jove regions; a wormhole-space id is `unknown_system`, the pack has none) |
| `expired` | `expiresAt` is in the past (a value in seconds instead of milliseconds lands here) |
| `limit` | a per-consumer limit is full (2000 markers, 16 routes) |
| `bad_value` | a value the schema cannot express (for example a route leg that is not a gate neighbour of the previous one and not one of the user's bridges) |

`skipped` lists at most 64 entries `{ index, kind: 'marker' | 'route', code }`, `index` being the position in the sent array. `skippedCount` is the total. An `expiresAt` more than 24 h ahead is clamped to 24 h; a marker with none lives 1 h.

### Methods

- `setLayer { layerId, label, markers?, routes?, areas? }` replaces the sub-layer `layerId`. At most 1000 markers per call (2000 per consumer), at most 16 routes per consumer with at most 512 `legs` each. Items of `areas` with `scope: 'system'` are drawn (they go with the sub-layer: the next `setLayer` replaces them, `clearLayer` and a restart of the map drop them); routes of `type: 'jump'` and area items of `scope: 'constellation'` or `'region'` pass the schema but are not drawn yet; they are counted in `ignored`. Result: `{ epoch, accepted: { markers, routes }, ignored: { areas, jumpRoutes }, skipped, skippedCount }`.
  - Marker: `{ id, system, kind, count?, label?, text?, text2?, tags?, ships?, at?, expiresAt? }`; `kind` is `report | hostile | friendly | ping | status | info`; `hostile` means enemies: its `count` is drawn as marks around the system, one per enemy. `ships` (new in 1.1.0) is `{ class, count }[]`, at most 13 entries, and says which of them are known: `class` is `dreadnought | carrier | battleship | battlecruiser | cruiser | destroyer | frigate | corvette | shuttle | freighter | industrialcommand | hauler | mining`, `count` 1..9999. A known ship is a symbol of its class, anyone else a dot. At most 8 symbols and 24 marks; the badge carries the rest. What `ships` says above `count` is ignored, the heaviest class first, and other kinds never show it. `at` is the report time for the age on the card (default: the time of receipt).
  - Route: `{ id, type: 'gate' | 'jump', legs: number[], label?, expiresAt? }`; `legs` are system ids in order, each a gate neighbour of the previous one or one of the user's loaded bridges.
  - Areas: `{ legend (at most 60), scale: 'heat' | 'cool' | 'diverging', min?, max?, items }`, at most 256 items `{ id, scope: 'system' | 'constellation' | 'region', ids (at most 2000), value, label?, text? (at most 400) }`.
- `updateMarkers { layerId, markers }` adds or replaces markers by id (at most 1000). Result: `{ epoch, layerKnown, accepted, skipped, skippedCount }`. `layerKnown: false` means the sub-layer does not exist (after a restart or a clear; never because the map was hidden): call `setLayer`.
- `removeMarkers { layerId, ids }` removes markers by id (at most 1000 ids). Result: `{ epoch, layerKnown, removed }`.
- `clearLayer { layerId? }` removes one sub-layer, or all of the caller's layers without `layerId`. Result: `{ epoch, cleared }` (the number of sub-layers).
- `route { from, to, type, mode?, avoid?, ship?, jdc?, useJumpBridges? }` answers a route between two systems. `from` and `to` are a system id or an exact system name. `type: 'gate'` is answered in 1.0.0; `mode` is `fastest` (default) or `safest`; `avoid` lists at most 256 system ids; `ship` (a type id) and `jdc` (0..5) belong to jump routes (not available yet); `useJumpBridges: true` also uses the user's jump bridge network (default false, so a route does not change unless asked; the legs then include the bridge ends, and a leg that a bridge enters carries `bridge: true`; `setLayer` accepts a route hop that is a gate or one of the user's current bridges, so the legs can be drawn as returned). Result: `{ epoch, found, jumps, legs }` with `legs: { id, name, security, band: 'high' | 'low' | 'null', ly?, bridge?: true }[]` from `from` to `to` inclusive; `security` has one decimal, as EVE shows it. No path (also when `from` or `to` is in `avoid`, or one end is in Pochven) gives `found: false` and no legs; `from` equal to `to` gives `found: true`, `jumps: 0`.
- `system { id } | { name }` (exactly one of the two). Result: `{ epoch, id, name, security, trueSecurity, band, regionId, regionName, constellationId, constellationName, drawn, neighbours }`. Answers for systems the map does not draw too (`drawn: false`).
- `systemsWithin { id, jumps }` lists the systems within 0..10 gate jumps of `id` (a system id or name). Result: `{ epoch, center, systems: { id, jumps }[] }`, ascending by `jumps`, then `id`, at most 1024 entries.
