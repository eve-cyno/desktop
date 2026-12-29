# Intel (`dev.evecyno.intel`)

The Intel plugin. It is an extended first-party plugin installed from the Marketplace. It reads intel reports, shows hostiles on the map and warns you when they come close.

## What it does now

Pasting and clipboard watching: the plugin reads what you hand it: a line pasted into the box, or a line you copy while clipboard watching is on. Each line that names a system becomes a row in the feed and a marker on the map. `+12` draws twelve marks around the system: a symbol of its class for a known ship, a dot for anyone else. Which class a ship is comes from its SDE group. Force Auxiliary, Supercarrier, Titan, Blockade Runner, Deep Space Transport, Expedition Command Ship and Special Edition Yachts are not confirmed against the game's ship tree, so they go by role and stay unverified; a capsule stays a dot. `clr` closes it. A report expires after 15 minutes. A line the plugin cannot place, such as a short name two systems share, shows its candidates and waits for your click. Pasted text whose only hint is such a word is dropped unless the line also has a count, a ship or a keyword: any word can be a system's name. A line copied from the chat keeps its speaker and log time; a line with no speaker never counts as a follow-up, and an old line shows in the feed but writes nothing.

Channel reading and alarms: the plugin reads the channels you pick. A line from a channel goes through the same parser, and the status band says whether each picked channel has a live log file. An alarm fires for a channel report that opens a system or makes its count grow, and for an open report a character of yours comes near: a toast with a sound up to 2 jumps from an online character or a home system, a toast with no sound up to 5, once per system in 5 minutes unless it moves from quiet to loud. Paste, follow-ups, `clr` and questions never alarm. Both ranges, the sound, the expiry and the home systems are settings.

Actions answer on a click. An open row whose system is known has an action strip. *Kills* lists up to 10 kills of the last hour with age, ship, ISK, attackers, a zKillboard link that opens the kill in the browser, and the names of its sources, with each link and license in a tooltip, and marks the system in the map's `kills` sub-layer: a count and a word, no marks around the system. While the server has no `get_recent_kills`, it shows the hourly counters of `get_system_activity` and says they are hourly. A data quota is a normal state that names the wait. *Route* draws a route in the `routes` sub-layer from your nearest online selected character, with the jump bridges the map knows. *Waypoint: <character>*, one chip per online selected character, sets one autopilot waypoint in that character's client, one click each. These actions ask the data service and the game only on a click: a report arriving calls neither.

Three views beside the feed, picked on the tab bar: **Gate camps**, **Route danger** and **Roam targets**. They read three public files that the data service publishes about gate kills: the gates of the last 2 hours, the systems of the last full ESI hour, and a 28-day profile per gate. The host downloads these files, keeps one copy for every plugin and asks again no sooner than the file's own refresh time; a view fetches only while it is open or its *Show on map* switch has something to draw. Each view's *Show on map* choice is remembered. Gate camps is on until you switch it off, Route danger and Roam targets are off. So from the first start Intel downloads the public gate file about once a minute without the tab being opened, and sends nothing about you with it. While a Map is missing the switch reads as off and nothing is fetched for it; the choice is kept and applies when the Map answers again.

- *Gate camps* lists the gates with kills, sorted by jumps from your online characters and home systems, with the state of each gate in words (a fight, a likely camp, a gank pattern, kills). A *Show* picker (Fight, Likely camp, Gank pattern, Kills; all four at first) chooses which states are listed and drawn; when none of the checked states holds a gate, the view says how many gates had kills in other states. A snapshot the collector trimmed says how many gates with kills only are not listed. A row opens on its sentence and, once the profile has loaded, on its 28-day profile. *Show on map* (on until you switch it off) draws one `camps` marker per system that has a listed gate in the Fight, Likely camp or Gank pattern state, labelled `fight`, `camp` or `gank` by the worst of them; gates with kills and no camp pattern stay in the list only. The Map's *Layers* list names the layer from Intel's start, as *Gate camps (off in Intel)* while the switch is off. If the Map restarts on its own while the layer is empty, the layer is not listed again until Intel next sends to it: the first camp marker while the switch is on, a press on the switch, or an Intel restart.
- *Route danger* asks the map plugin for a route (From, To, your jump bridges), checks each hop against the gate kills, names the worst hop, and can draw the route and the hops in the `danger` sub-layer. *Avoid camped systems* sends the map the systems to go around; *Count as camped* chooses the gate states that count (Fight, Likely camp and Gank pattern at first). Hop rows always show every state.
- *Roam targets* lists every system within the jumps you type of a start system (any whole number from 1; the field starts empty), in the security bands you tick (all three at first), minus the systems with a gate in one of the states you tick under *Leave out systems with* (Fight, Likely camp and Gank pattern at first; the view names the set above the list). There is no top list and no score: each row shows the raw numbers of the last full ESI hour, namely NPC kills, ship and pod kills and jumps through the system, and every column head sorts the list (NPC kills, most first, by default; ties go to the nearer system, then the lower id). A line above the list says how many systems it holds. The bands, the jumps and the sort are remembered. With *Show on map* on, the `roam` sub-layer shades every listed system by its NPC kills; systems with the same count share one area, and the Map takes at most 256 areas, so on a huge list the view says how many systems the map does not draw (the list has them all). Roam needs a Map of version 1.2 or newer (areas); with an older Map the switch is off and the banner says the Map is missing. An hour the data service did not collect lists nothing, and the view says so.

The data comes from killmails on zKillboard and from the game's ESI; the files carry their credit and each view shows it: zKillboard; killmails and ESI data are Fenris Creations game data. A camp is a pattern in public kills, not a fact: the files are minutes behind the game, and the footer of each view says how far.

## Distribution

The app does not ship this plugin: it is an extended first-party plugin, installed and updated from the Marketplace. It is not a built-in plugin and gets no built-in grants; chat and the universe pack reach it only through the first-party exemption (`host/src/firstpartyallow.ts`). Its version is its own (`plugin.json`; the release scripts do not bump it). Uninstalling it from the Marketplace removes the plugin's data. The build in `dist/` is for the tests and for making the release archive (`scripts/archive.mjs`, `dist/<id>-<version>.zip`).

## What it never does

- It never puts a pilot name or a word of chat on the map, in a toast or on the tile, and your location only in the one route you ask for: that route starts at your character. Markers and alarms are built only from ship names, system names, counts and keywords, plus the name of your own character or home system in an alarm.
- It never stores a chat line. The feed lives in memory. Storage holds which regions a channel talks about, as counts, three Roam targets choices (the checked security bands, the jumps value and the sort column), three state pickers (Show, Count as camped, Leave out systems with) and the three *Show on map* switches.
- It never sends a line anywhere. Text that is not intel is dropped and never kept. Your characters' locations stay on your computer: in the page's memory and in the app's ESI cache, like any ESI answer. A route's start goes to the map plugin and nowhere else.
- A click on Kills sends the system's name to `data.eve-cyno.dev`, through the host, and nothing else: no line, no character, no location. Only that server talks to zKillboard, and it caches.
- The three views send nothing about you. The route, the start system, the home systems and your characters stay on the device: the host asks for the three public files by name, with a plain GET and no data key, and nothing in the request says which system or which character you looked at. The map plugin gets the route and the markers, and nobody else does. Everything the files hold, such as alliance names, goes into the page as text only.
- It changes nothing in the game without a click: one click, one waypoint.
- It never opens a link in a line: no `dscan.info`, no `adashboard.info`. A link is shown as text.
- Uninstalling it from the Marketplace removes its stored choices (the pickers, the map switches and the region counts) with the plugin.

## Alarm sounds

Twelve short recordings in `static/sounds`, each under CC0 and cut to one cycle of about a second or less, then levelled so that the loudest 100 ms sit at -10 dBFS.

| Id | Setting | Source |
|---|---|---|
| `nuclear` | Nuclear alarm | [Nuclear Alarm](https://freesound.org/people/plasterbrain/sounds/242856/), plasterbrain, Freesound |
| `pulse` | Alarm pulse | [Alarm.wav](https://freesound.org/people/AwesomeGamesNetwork/sounds/326089/), AwesomeGamesNetwork, Freesound |
| `klaxon` | Ship klaxon | [Klaxon off axis short](https://freesound.org/people/jameswrowles/sounds/514982/), jameswrowles, Freesound |
| `rising` | Rising klaxon | [Klaxon 8](https://freesound.org/people/SieuAmThanh/sounds/614306/), SieuAmThanh, Freesound |
| `scan` | Scanning | [Scanning For Hostiles](https://freesound.org/people/Snoops_Audio1/sounds/807656/), Snoops_Audio1, Freesound |
| `siren` | Siren | [Sirens and alarm noise](https://opengameart.org/content/sirens-and-alarm-noise), OpenGameArt |
| `burst` | Short alarm | [Short alarm](https://opengameart.org/content/short-alarm), OpenGameArt |
| `base` | Base alarm | [sci-fi facility alarm loop](https://freesound.org/people/buzzsaw08/sounds/532946/), buzzsaw08, Freesound |
| `chord` | Rising chord | [Interface Sounds](https://opengameart.org/content/interface-sounds), `confirmation_002`, Kenney |
| `fall` | Falling signal | [Interface Sounds](https://opengameart.org/content/interface-sounds), `question_001`, Kenney |
| `hit` | Reverb hit | [ui confirm1](https://freesound.org/people/Tissman/sounds/530773/), Tissman, Freesound |
| `low` | Low signal | [Alert/notification sound](https://opengameart.org/content/alertnotification-sound), OpenGameArt |

The Freesound files come from the public high-quality previews, not from the originals.

## Permissions

- `data: sde.universe`: the system names and regions, from the copy of the universe that ships with the app.
- `clipboard: read`: off by default; you turn it on in Settings, Privacy.
- `logs: chatlogs`: the channels you pick, and no other. The rule against chat for a plugin that can send data out has one exception: the official first-party install of this plugin's id from the Marketplace. A copy from any other source, a manual copy or a development folder gets no chat. Other players' names in a line reach the page and stay there.
- `characters: selected`, `esi` with `esi-location.read_location.v1` and `esi-location.read_online.v1`: where your online characters are, for the alarm.
- `esi-ui.write_waypoint.v1`: the waypoint. A character that signed in before needs one re-authorization for this scope; until then the chip says so, and everything else keeps working.
- `network: https://data.eve-cyno.dev`: the kills, through `dataapi`; the three views read the public gate files through the same API's `dataset` call, which needs no data key and no new permission. This is the only origin, the page never fetches it itself, and the official install keeps chat with it (the same exception).
- `notifications`, `background`: the alarm has to reach you while you look at the game. Once installed from the Marketplace, the install prompt lists running in the background, and you can take it back in Settings, Privacy.
- `services: evecyno.map`: the markers, with a count per ship class. That field is new in 1.1.0. A manifest can only ask for a major (`^1`), so the plugin checks the Map's version at run time. Without the map, or with one that is too old, the feed keeps working and the page says so.

## Accuracy

Measured with `scripts/measure.mjs` on 300 unique lines from 30 Oct 16:43 to 1 Nov 00:39 UTC, out of 965 unique lines after 29 Oct. The aim was lines from after 31 Oct, but those gave only 34. They were labelled without sight of the parser. Aliases and fixtures saw no line from these days. The keyword list came from the whole capture, 30 and 31 Oct included, so the sample is not fully clean.

| Measure | Result |
|---|---|
| Precision of alarm-eligible lines (gate: at least 98%) | **97.2%** (209 of 215), below the gate; accepted as is on 1 Nov 2026 |
| Recall of the system | 95.2% (257 of 270) |
| Status | 93.7% (281 of 300) |
| Count on right reports | 95.2% (199 of 209) |
| Ships on right reports | 78.3% (36 of 46) |

Of the 6 lines that would have alarmed wrongly, 2 name a gate and the parser took the gate's far side as the system, 3 are not reports (a question with no `?`, chatter, a report with a trailing `clr`), and 1 is a d-scan link at a gate that the labeller called chatter and a person could call a report. These numbers come from one coalition's channels over two days, so they do not prove the rate elsewhere. Tuning on these lines would spoil them: a second round needs newer lines.

## Unverified

Detecting a Local list and a raw d-scan is off (`DETECT_LOCAL`, `DETECT_DSCAN` in `src/logic/detect.ts`). No real sample of either has been seen, and the rule is to build these from real samples only. Until then a pasted Local list is read as intel lines or dropped. The Local box and its flow exist and are tested behind the flag.
