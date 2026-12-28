# Map route menu and click shortcuts: design

This is the design of the map plugin's right-click route menu and click shortcuts. It is a record of how the feature was designed and built.

Date 2026-11-03. Plugin `dev.evecyno.map`, host plugin API 1.9.0. Board: `plugins/map/design/board-route-menu-2026-11-03.html`.
Builds on `2026-11-03-dp2-route-esi-design.md` (Send to EVE, `esi.setWaypoints`). Status: the questions of section 15 are answered. Built. A manual test (2026-11-10) showed that the game ignores a route sent to a logged-out character, so since 2026-11-11 the map never sends to one (section 15, question 2; board note b3 updated).

## 1. Intent

Send to EVE works from the Route panel. The goal is to send without opening the panel:

- Right-click on a system opens a menu: "Route to X" (draw only), "Route and send to one character" (the user picks it), "Route and send to a group", "Route and send to all".
- Click shortcuts: Ctrl+click sends to one specific character, Ctrl+Shift+click sends to all, "and so on" (this spec proposes the full set).
- Added during design: the menu will grow (system info, marks, intel, copy name, add as waypoint). It must be an extensible menu driven by a table, not a fixed list of four route actions.

## 2. What exists (checked in the code)

Map input today. Every binding of the plugin page, found by searching `plugins/map/src` for listeners and modifier checks:

| Input | Where | Does |
|---|---|---|
| Left press, release without moving 3 px (`DRAG_PX`) | `render/engine.ts` `onDown`/`onUp`, hit radius 10 px (`HIT_PX`) | Pick. New Eden: opens the system's region and pins its card. Region and Distance: pins the card. Empty ground: unpins. Modifiers are not read: Ctrl+click and Shift+click do the same as a click today. |
| Left drag | `engine.ts` `onMove` | Pans. |
| Wheel | `engine.ts` `onWheel` (also forwarded from portraits, `pages/mapthumbs.ts`) | Zooms at the cursor. |
| Right press, middle press | `engine.ts` `onDown` returns on `button !== 0` | Nothing. No `contextmenu` listener anywhere in the plugin; Electron shows no native menu in a plugin page. |
| Hover | `engine.ts` `onMove`, `pages/tabs-view.ts` | Hover card. |
| Escape (document) | `tabs-view.ts` `onKey` | Unpins the card. |
| Enter, arrows, Escape in the search, From, To and Avoid boxes | `pages/typeahead.ts` | Typeahead; Escape stops propagation. |
| Arrows on List/Graph; Enter, Space on graph pills | `pages/regiongraph-view.ts` | Regions switch and open. |
| Escape in the picker and the Use route of menu | `pages/send-view.ts` | Close, focus back to the button. |
| Clicks on portraits, border marks, side panel controls | `mapthumbs.ts`, `links-view.ts`, panels | Follow, open region, panel actions. |
| Ctrl+K | host `plugins.ts` `before-input-event` | Swallowed by the host (its chord); the plugin never sees it. Nothing else is intercepted. |

Note: a left click does not set the route ends. From and To are typed; From is filled with the followed character's system until the user types one (`route-view.ts` `setFollowedFrom`). The canvas is not focusable (no `tabindex`), so a system on the canvas has no keyboard path except the search box, which centres and pins it.

Gestures (`host/src/gesture.ts`, `host/src/plugins.ts`). A `mouseDown` (any button) or a non-repeat `rawKeyDown` in the plugin's page grants one credit; it lasts 1000 ms; a plugin holds at most 4. `esi.setWaypoints` checks a credit before any work (`methods.ts`), spends exactly one per batch after the whole-call checks, and only from the main page. Events a page makes itself earn no credit.

Characters and groups. `characters.list()` and `characters.groups()` (host groups, made in Settings, Characters; each character in at most one group; narrowed to what the map may see). The map has `characters: "all"`. The multi-client plugin's cycle groups are that plugin's own storage: it provides no service and has no `characters` grant, so the map cannot read them. The map knows who is online (window list) and each character's last system (`app/characters.ts`), and which character it follows (Characters box, or Active: the active EVE window's character).

Send to EVE (`logic/sendflow.ts`, `pages/send-view.ts`): one `setWaypoints` call per click with `clearOtherWaypoints: true`; destination only by default, every jump as an option (50 waypoints, 200 in all); one result line per character; sent routes stored per character (`sent:v1`) for "Use route of"; the panel's targets are saved in prefs (`send.characterIds`). No per-character scope knowledge before a send (`characters.list()` carries no scopes).

Precedent for a context menu in this product: the host's tile menu (`host/renderer-src/home.ts`, `menus.ts`): `contextmenu` event, plus the ContextMenu key or Shift+F10 on the focused element; arrows, Home, End, Tab move; Enter or Space runs; Escape or a press outside closes, and that press is swallowed; focus returns to the opener; a separator shows only between two visible groups.

OS and window manager (checked on the development machine on 2026-11-03, not guessed): KDE Plasma 6.8.1 on Wayland. `/usr/share/config.kcfg/kwin.kcfg` gives `CommandAllKey` the default `Meta`; `~/.config/kwinrc` has no `[MouseBindings]` group. So on that desktop Meta+press moves or resizes the window and never reaches the page; Alt, Ctrl and Shift presses reach it. Not checked on this machine: Plasma 5, Xfce, GNOME, Cinnamon, MATE, Windows. Several Linux window managers move windows on Alt+drag by default, so Alt is unreliable across users. Product builds have no application menu (`host/src/appmenu.ts`), so a lone Alt does not open a menu bar on Windows. The product ships for Linux and Windows only; on macOS Ctrl+click is a right click, which would matter only if macOS ships.

## 3. Decisions (summary; reasons in the sections below)

1. One menu model for everything: a plugin-internal table of groups and entries (section 4). Shortcuts are a column of that table, so a click shortcut runs exactly the entry the menu shows, with the same rules and texts.
2. Plugin-only. No new plugin API minor; 1.10.0 stays free for other planned work. One map manifest change: a boolean setting (no new permission, no re-consent).
3. The menu is HTML inside the map page, reusing the `.map-menu` look (variant `.map-cm`), not a native host menu.
4. Shortcuts: Shift+click = Route to X; Ctrl+click = route and send to the followed character; Ctrl+Shift+click = route and send to all online characters. Alt, Meta and middle click stay unassigned. A plain click is unchanged.
5. Sends happen at once, no confirmation. A delayed "undo window" before sending is impossible (the credit lasts 1 s). Instead every send made from the map gets Undo, which re-sends each character's previous map route.
6. A destination-only send (the default) needs only the clicked system: the game routes each character from where it is. The map's route is drawn for the user to see. "Every jump" needs the map's path from the start; without one the send goes as the destination and says so.
7. Results of a send made from the stage show in a toast in the stage (bottom left), and in the Route panel's result lines as today when that panel shows the route.
8. Keyboard: the canvas becomes focusable; Shift+F10 or the ContextMenu key opens the menu for the pinned system, on the canvas or in the search box. Every menu action also has the Route panel path.
9. Other plugins' entries: not now. They need a host change (section 11). The table is shaped so a contributed group can be added later as one more row source.

## 4. Menu model (extensible)

### 4.1 Context: what the menu receives

Built once when the menu opens (or a shortcut fires), from state already in memory. Entries read only this, so their rules are pure and unit-tested.

```ts
type MenuTarget =
  | { kind: 'system'; idx: number; id: number; regionId: number; markers: number }  // a node on the canvas (markers: count of visible markers there)
  | { kind: 'character'; characterId: number; idx: number | null }                 // a portrait on the map (later rows)
  | { kind: 'link'; fromIdx: number; toIdx: number; regionId: number }             // a border link mark (later rows)
  | { kind: 'region'; regionId: number }                                           // a Regions list row or graph pill (later rows)
  | { kind: 'empty'; view: ViewKind; regionId: number | null };                    // empty ground
interface MenuContext {
  target: MenuTarget;
  view: ViewKind;                         // universe | region | distance | regions
  via: 'pointer' | 'keyboard';
  at: { x: number; y: number };           // stage px: where to place the menu
  route: { start: number | null;          // From as it resolves now (typed, else the followed character's system), system index
           path: number[] | null;          // start..target found with the panel's mode, avoid list and bridges; null when none
           why: 'no_start' | 'is_start' | 'avoided' | 'none' | null;
           every: boolean; everyNote: string | null };   // the panel's switch, and why it cannot apply to this route
  send: { available: boolean; busy: boolean;             // esi.setWaypoints exists and the model is idle
          characters: { id: number; name: string; online: boolean; portrait?: string | null }[];
          groups: { id: string; name: string; characterIds: number[] }[];
          shortcutId: number | null; shortcutWhy: 'none_followed' | 'active_no_char' | null;   // the Ctrl+click character
          lastFail: ReadonlyMap<number, 'reauth'> };     // learned from the last result lines (no scope knowledge before a send)
  grants: { characters: boolean; esi: boolean; windows: boolean; clipboard: boolean };
  shortcutsOn: boolean;                   // the setting
}
```

v1 builds entries for `system` only. A right-click on any other target builds the context, finds no visible entry and opens nothing (the hover card stays). Later rows can add targets without touching the view.

### 4.2 Tables

Groups (`logic/menu.ts`):

| id | order | label (screen readers; header of a collapsed row) | collapse | source |
|---|---|---|---|---|
| `route` | 10 | Route | never | map (v1) |
| `system` | 20 | System | auto | map (later) |
| `marks` | 30 | Marks | auto | map (later) |
| `plugin:<id>` | 100+ | the contributor's name | always | another plugin (later, needs section 11 path B) |

Entry row shape:

```ts
interface MenuEntry {
  id: string;                       // 'route.to', 'route.send.char', ...
  group: string; order: number;
  targets: MenuTarget['kind'][];
  label(c: MenuContext): string;
  click?: 'shift' | 'ctrl' | 'ctrl+shift';      // the click shortcut; unique across the table (unit test)
  visible?(c: MenuContext): boolean;            // default: true
  disabled?(c: MenuContext): string | null;     // the reason, shown under the label; null = enabled
  children?(c: MenuContext): MenuChild[];       // a submenu (one level only); a row with children has no run
  run?(c: MenuContext): void;                   // starts any host call synchronously (gesture: section 7)
}
interface MenuChild { id: string; label: string; detail?: string; warn?: boolean; tag?: string; portrait?: CharRef; disabled?: string | null; run(c: MenuContext): void }
```

Rules (`buildMenu(ctx, GROUPS, ENTRIES)` returns a plain model the view draws; all pure):

1. Groups by `order`, entries by `order` inside a group.
2. An entry shows when its `targets` include the target kind and `visible` is true. A group with no visible entry disappears.
3. A separator stands only between two visible groups (the host menu rule).
4. Disabled entries stay in place and focusable, dimmed, with the reason as a second line; they never run. Rows next to each other with the same reason show it once, under the last of them; each row still carries it in its accessible description.
5. Collapse: `never` keeps the group inline; `auto` turns the group into one row "<label> ▸" when it has more than 4 visible entries; `always` is always one row (contributed groups).
6. Submenus are one level deep. A submenu row cannot open another.
7. The top level holds at most 12 rows (entries plus collapsed group rows). A unit test computes the worst case over all targets and fails above 12.
8. A context with no visible row opens no menu.
9. A shortcut fires the entry whose `click` matches, on a `system` target only. A disabled entry does not run; its reason shows in the toast. With the setting off, modifier clicks behave as plain clicks.

Adding an entry is one row in `ENTRIES` (label, group, order, targets, rules, run) and its unit test. No layout code. A new group is one row in `GROUPS`.

### 4.3 Long menus and placement

- Placement: at the pointer (keyboard: at the system's screen point), flipped to stay inside the stage with an 8 px margin (the card's rule, `pages/card-view.ts` `placeCard`). The menu cannot leave the plugin view: it is HTML in the page.
- Height: at most the stage height minus 16 px. Above that the rows scroll inside the menu; the header stays at the top. The board shows this state.
- Width: 240 to 340 px (never wider than the stage minus 16 px); long names are cut with an ellipsis, the full text in `title` and the accessible name.
- Submenu: opens beside its row, to the right, else to the left. When neither side has room (a stage narrower than two menus, about 540 px), it opens in place: the menu body is replaced by the submenu with a Back row at the top. A submenu list scrolls above 10 rows and has type-ahead.
- While the menu is open the hover card is hidden and the target system keeps the hover ring.
- The menu closes on: Escape, a press outside (swallowed, so it does not pick or unpin), a wheel or drag on the stage, a tab or scene change, a new universe, the window losing focus, and after an entry runs.

### 4.4 Future rows (not in v1; they prove the model)

| Group | Entry | Target | Note |
|---|---|---|---|
| route | Set as start | system | Fills From. |
| route | Avoid X / Stop avoiding X | system | The panel's avoid list. |
| route | Add X as a waypoint ▸ (one, group, all online) | system | `setWaypoints` with `clearOtherWaypoints: false`: appends, keeps the route. |
| route | Route and send to all online | character portrait | Gathers everyone at that character's system. |
| system | Copy name | system | Needs `permissions.clipboard` write: a manifest change with re-consent; hidden without the grant. |
| system | Set as distance centre | system | Opens Distance on it. |
| system | Open its region | system, link | |
| marks | Mark this system, Clear my marks here | system | A user layer, like "Your route". |
| plugin:Intel | Hostiles here (3) ▸, Report clear | system | Contributed; needs the host change of section 11. |

## 5. Action table v1

Menu on a system (target `system`), top to bottom. `X` is the clicked system.

| Entry | Label | Shortcut | Does | Disabled when (exact reason text) |
|---|---|---|---|---|
| `route.to` | Route to X | Shift+click | To := X, find and draw the route as Find route does. No send, no gesture. A toast says the result when the Route panel is closed. | "Set a start: type From in Route, or follow a character" (no start); "X is the start"; "No route with these systems avoided"; "No route between these systems" |
| `route.send.char` | Route and send to a character ▸ | (Ctrl+click on the marked row) | Submenu of characters. A row: draw the route as above, then send to that character. | "Add a character in Characters" (none); "This map cannot set waypoints. Update the plugin permissions in Plugins." (no `setWaypoints` or no scope in the manifest); "Sending…" (busy) |
| `route.send.group` | Route and send to a group ▸ | none | Submenu of host groups. A row: draw, then send to the group's members (the first 20). | as above, plus "No groups yet. Make one in Settings, Characters." |
| `route.send.all` | Route and send to all online (n) | Ctrl+Shift+click | Draw, then send to every character with an EVE window open (the first 20). Without the window list: every character, label "Route and send to all (n)". | as above, plus "No character has an EVE window open" |

Character submenu rows: the 22 px portrait of the Characters box (`span.map-pt`, offline greyed and dashed), the name, and on the right "Ctrl+click" on the shortcut character. Order: the followed character first, then online by name, then offline by name (the Regions cards' order). A row whose last send said so shows "needs re-authorisation" in the warning colour; it stays enabled (sending again tries). An offline character (the window list is granted and no EVE window carries its id) is disabled with the reason "offline. Log in to send" (the game ignores a route sent to a logged-out character). Without the window grant every row reads online and nothing is disabled. Up to 20 shown before the list scrolls; there is no cap on the list itself.

Group submenu rows: the group name and "3 characters"; a group of more than 20 says "20 of 23 at a time". When some members are offline (window list granted) it says "2 of 3 online"; a group with nobody online is disabled with "nobody in it is online"; above 20 online with some offline it reads "22 of 25 online, 20 at a time". Order: the host's order.

Click shortcuts on the canvas (any view that draws the canvas: New Eden, Region, Distance):

| Press | Today | Proposed | Conflicts checked |
|---|---|---|---|
| Click | pick | unchanged | none |
| Shift+click | pick | `route.to` | Chromium may extend a text selection on Shift+press: the stage gets `user-select:none` (board CSS). |
| Ctrl+click | pick | `route.send.char` for the shortcut character | none on KDE 6.8.1 or Windows; macOS (not shipped) would see a right click |
| Ctrl+Shift+click | pick | `route.send.all` | none found |
| Alt+click, Ctrl+Alt+click | pick | unassigned (plain pick) | free on KWin with its defaults (Meta is the move key), but Alt+drag moves windows on several other Linux desktops: unreliable |
| Meta+click | never reaches the page on KDE | unassigned | KWin `CommandAllKey=Meta` |
| Middle click | nothing | unassigned | |
| Right click | nothing | opens the menu | |
| Shift+F10, ContextMenu key | nothing | opens the menu for the pinned system (canvas or search box focused) | the host tile menu uses the same keys |
| Any drag with modifiers | pan | pan; never sends | `DRAG_PX` decides |
| Modifier click on empty ground | unpins | does nothing | |

Modifiers are read at the press; the action runs at the release, when the press did not become a drag and hit a system. A modifier click never navigates (no region change in New Eden, no pin).

The shortcut character is the character the map follows (Characters box): the chosen one, or in Active mode the active EVE window's character. Question 1 of section 15 gives the alternatives.

## 6. Behaviour

Start. The start is what From resolves to at that moment: the typed system, else the followed character's system. None: "Route to" is disabled; sends still work for destination only.

What a send sends. Destination only (the panel's saved switch, default): `[X]`, whatever the map's route; the game routes each character from where it is. Every jump: the found path from the start, as the panel does; no path, or more than 50 jumps, or over 200 waypoints: sent as the destination, with the reason in the menu's sub-line and the toast. X is the start: the route is empty, sends go as the destination (useful: gather the others where the followed character is).

Order in the handler. For destination only the host call is made first, then the route is drawn. For every jump the path is found first (synchronous, a few ms), then the call.

Targets. A menu or shortcut send has its own targets: one character, a group's online members, or all online. Never an offline character (window list granted): Ctrl+click on an offline followed character shows its toast and makes no call; a group send leaves its offline members out and the toast names them. `sent:v1` is written only for the characters actually sent to. The online state is read again at click time (not from the context the menu opened with), and again for "Send again", "Send to the other n" and Undo: a character that logged out since is left out (named in the toast; Undo skips it). If the window list cannot be read, nobody is called offline. It does not change the panel's saved selection (`send.characterIds`). More than 20: the first 20 in the submenu order, and the toast offers "Send to the other n" (a new click, a new credit). The every-jump cap of 200 waypoints counts the actual targets.

Use route of. A menu or shortcut send is recorded per character exactly like a panel send (`recordSent`), so "Use route of X" lists it, and Undo can use the entry it replaced.

Busy. One send at a time (the model's `busy`). The menu shows "Sending…" on the send entries; a shortcut while busy only shows the toast "Still sending. Wait for the result."

Lists in memory. A shortcut has no time to read anything (section 7). The characters, groups, online state and followed character are kept fresh: on start, on the characters feed's changes, when the map is shown again, and each time the menu opens. A stale id is caught by the host (`not_found`) and the map refreshes.

## 7. Gesture and safety

- The press earns the credit (mouseDown, 1000 ms). The send must reach the host within that second: the release handler calls `setWaypoints` synchronously. A press held longer than about one second loses the credit; the host answers "no user gesture" and the toast says "The click was held too long. Click again."
- In the menu, the press on the entry earns its own credit; the time spent reading the menu does not matter. Enter or Space on an entry is a key press and earns one too.
- A confirmation step was considered and left out (question 3 of section 15). A "send in 3 s, cancel" step is impossible: the credit would be gone.
- Undo. When a send starts, the model keeps in memory each target's previous map route (the `sent:v1` entry it is about to replace, or none). Undo re-sends those routes with `clearOtherWaypoints: true`. One click is one credit is one `setWaypoints` call, and one call carries one destination list. So: when all targets had the same previous route, Undo sends it at once. When they differ, Undo sends nothing and turns the toast into a chooser with one button per previous route ("Back to Amarr (2)", "Back to Jita (1)"); targets without a previous map route are named ("No earlier map route for Vela Nyx"). For an every-jump previous route the path is found again from its stored inputs; when none is found that button is disabled ("No route now"). After Undo the restored route is the character's stored route.
- What Undo cannot do: ESI cannot read a character's autopilot and has no "clear route" call. Undo restores the last route the map sent, not one set in the game. "Clear route" in the panel only clears the map. Per batch (2026-11-06): a send to more than 20 characters goes out in batches of 20 (`takeBatch`), and "Send to the other n" starts a new send, so Undo covers one batch, the last one sent; the previous routes of the first 20 are no longer kept. The decision above stands.
- Guards against a mistaken Ctrl+Shift+click: it needs a hit on a system (empty ground does nothing); a drag never sends; a second press while busy does nothing; the toast names what went where.

## 8. States and texts (exact)

Menu header: the system name, its security chip (`.map-sec`) and region. Sub-line:

| State | Sub-line |
|---|---|
| route found, destination only | From Jita · 4 jumps · destination only |
| route found, every jump | From Jita · 4 jumps · every jump (4 waypoints) |
| every jump cannot apply | From Jita · 61 jumps · destination only (every jump: 50 at most) |
| no start | No start: EVE routes each character from where it is |
| X is the start | Hophib is the start · destination only |
| avoid list blocks | From Jita · no route with these systems avoided · destination only |

Toast texts:

| Case | Text | Buttons |
|---|---|---|
| sent to one | Hophib sent to Hophib Ranger. | Undo, Close |
| sent to many | Hophib sent to 3 characters. | Undo, Details, Close |
| every jump | Route to Hophib sent to 3 characters, 4 waypoints each. | Undo, Details, Close |
| partial | Hophib sent to 2 of 3 characters. + the panel's result lines (`logic/sendresult.ts`) | Send again (1), Undo, Close |
| fell back to destination | second line: Sent as the destination: no route for every jump. | |
| over 20 | Sent to 20 of 23. The host takes 20 at a time. | Send to the other 3, Undo (one batch: see section 7), Close |
| route only (Shift+click or Route to) | Route to Hophib: 4 jumps from Jita. | Show list, Close |
| undo done | Back to the earlier route for 3 characters. | Close |
| Undo pressed, earlier routes differ | Undo: send each character its earlier map route. Second line: No earlier map route for Vela Nyx. | Back to Amarr (2), Back to Jita (1), Close |
| busy | Still sending. Wait for the result. | |
| credit lost | The click was held too long. Click again. | |
| no shortcut character | Ctrl+click sends to the character you follow. Follow one in Characters. | |
| Active mode, no character in the window | The active EVE window has no character yet. | |
| nobody online | No character has an EVE window open. | |
| Ctrl+click, followed character offline | Hophib Ranger is offline. Log in first: the game ignores a route sent to an offline character. | |
| group send, some members offline | second line: Left out, offline: Vela Nyx (up to 3 names, else "Left out, offline: 4 characters"); joined to the fallback line when both apply | as the send |
| Send again or Send to the other n, one character gone offline | Hophib Ranger is offline. Log in first: the game ignores a route sent to an offline character. | |
| Send again or Send to the other n, several characters, none online | None of those characters is online. Log in first: the game ignores a route sent to an offline character. | |
| Undo, every character of the pressed route offline | the two texts above (one name, or several); the chooser button of such a route is disabled with "Offline. Log in first" | |
| Undo, some characters offline | Back to the earlier route for 2 characters. Second line: Left out, offline: Vela Nyx. If another earlier route can still go back, the chooser is drawn again instead | Close |
| group with nobody online at click time (the row was enabled when the menu opened; the online state is read again from the feed at the click) | Nobody in that group is online. Log in first: the game ignores a route sent to an offline character. | |
| no start (Shift+click) | Set a start: type From in Route, or follow a character. | |
| keyboard, nothing pinned | Find a system first, then press Shift+F10. | |
| host refused | the panel's texts (`sendError`): "The host did not accept the request: this plugin may not set waypoints. Update the plugin permissions in Plugins." / "A character is no longer available. Pick again." / "The host refused the request as written." / "The host could not send the route. Try again." | Close |

Route panel hint (discoverability, under Send to EVE): "Right-click a system on the map to route and send without this panel."

Setting (host-drawn form, Settings, Plugins, Map): title "Click shortcuts on the map", a switch, default on (question 4 of section 15), description "Shift+click draws a route to a system. Ctrl+click sends it to the character you follow, Ctrl+Shift+click to all online characters. Off: a click only selects; the right-click menu stays."

## 9. Results when the Route panel is closed

- A toast (`.map-toast`) at the bottom left of the stage (the Distance hint holds the bottom centre, Recenter the top right, the Distance bar the top left). One toast at a time; a new send replaces it.
- Success hides after 12 s, paused while the pointer or the focus is inside. Partial results and errors stay until closed.
- Details expands the per-character lines in the toast (`.map-res`, the panel's lines).
- "Show list" opens the Route panel. Opening the panel by itself on every menu action was rejected: the side panel shrinks the stage, which is bad in a small tile.
- With the Route panel open and the route on show, the lines and an Undo line also appear under Send to EVE (the same model). The panel's own sends get the Undo line too.

## 10. Accessibility

- Opening by keyboard: the canvas gets `tabindex="0"` and the focus ring; Shift+F10 or the ContextMenu key opens the menu for the pinned system at its screen point. The same keys in the search box, with the list closed, open it for the system the box found and pinned. Nothing pinned: the toast "Find a system first, then press Shift+F10."
- Inside: ArrowDown and ArrowUp move across all rows of all groups (wrap, skip the header and separators; disabled rows are focusable and read their reason); Home, End; Tab and Shift+Tab move like the arrows (the host menu's behaviour); a letter jumps to the next row starting with it; ArrowRight, Enter or Space on a submenu row opens it and focuses its first row; ArrowLeft or Escape in a submenu goes back to its row; Escape at the top closes the menu and stops propagation (the document Escape in `tabs-view.ts` must not also unpin); Enter or Space runs a row.
- Focus return: to what had focus before the menu opened (the canvas, the search box), else the canvas.
- Roles: `role="menu"` with `aria-label` "Actions for Hophib, 0.4, Heimatar" and `aria-describedby` on the sub-line; rows `role="menuitem"`; submenu rows `aria-haspopup="menu"` and `aria-expanded`; each group `role="group"` with `aria-label`; separators `role="separator"`; disabled rows `aria-disabled="true"`; the reason and the shortcut ("Shortcut: Ctrl+Shift+click") in `aria-describedby`. Character rows: the name, then "offline", "needs re-authorisation" or "Ctrl+click" in the description. The portrait is `aria-hidden`.
- Toast: `role="status"` and `aria-live="polite"` for results; `role="alert"` for failures. Its buttons are in the tab order.
- No mouse-only action: every entry runs from the keyboard menu, and every route and send also has the Route panel path. Click shortcuts are accelerators of entries, never the only way.
- Colour is never the only signal: disabled rows say why; warnings carry words.

## 11. Host and API impact

v1: none. All of it is plugin code:

| Need | How, today |
|---|---|
| A right-click menu | the page's own `contextmenu` event; HTML in the page |
| Keyboard menu | page key events (Shift+F10, ContextMenu); Ctrl+K is the host's and is not used |
| Character and group pickers | `characters.list()`, `characters.groups()` (granted) |
| Online state, followed character | the existing Characters feed (`windows`, `esi` location) |
| The send | `esi.setWaypoints` (1.8.0), one credit per click |
| Turning shortcuts off | one boolean in the map's `contributes.settings`; the host draws it; `settings.get` and `onChanged` are already used for jump bridges |

Manifest: `contributes.settings.properties.clickShortcuts` only. No permission change, so no re-consent. `engines` stays `^1.9`.

A host capability would be needed only for:

1. A native menu (Electron `Menu.popup` through a new `ui.contextMenu`). It could leave the view's bounds in a tiny tile, but it loses portraits, shortcut hints, disabled reasons and the map's look, and costs a host API minor. Not recommended: the HTML menu scrolls and drills in.
2. Entries from other plugins. Analysis:
   - Path A, through the `evecyno.map` service (a map service minor, no host change): a consumer such as Intel could register entries (`setMenuEntries`), and the map could show them. But services are one-way (consumer calls provider). The map cannot tell Intel that its entry was chosen, except by consuming a service of Intel's, and a consumer is consented to one provider per interface, so N contributors cannot each be called. Polling (`takePicks`) wastes calls and keeps waking the map (it undoes `suspendUnderPressure`). And the click's gesture credit belongs to the map: Intel could not spend it, so gesture-gated actions (waypoints, `host.openLink`, file dialogs) would fail. Rejected.
   - Path B, a host contribution point (a host API minor, after 1.10.0): `contributes.mapActions` (static labels, target kinds, a group label) in the contributor's manifest; the host gives the map the entries for a target and, on a pick, sends the contributor an `onAction({ id, target: { kind, systemId } })` event and moves the gesture credit to the contributor. Consent text on the contributor: "Adds entries to the map's menu; learns the system you pick them on." Only the target (a system id) crosses, never the map's characters or locations (the map README's no-names rule, `test/nonames.test.ts`, stays). Size L, host selftests and a freeze snapshot.
   - Recommendation: plugin-internal now; decide A or B when the first real contributor asks. The `MenuChild` and entry fields above are JSON-shaped on purpose, so a contributed group can be one more row source.

## 12. Tests

Unit tests (`plugins/map/test`, pure):

- `menu.test.ts`: group and entry order; separators only between visible groups; an all-hidden group disappears; disabled reasons exact; `collapse` never, auto (more than 4), always; at most 12 top-level rows over every target kind; unique `click` bindings; no menu for `empty`, `region`, `link`, `character` in v1; labels exact ("Route and send to all online (3)", "Route and send to all (3)" without the window list).
- `menuctx.test.ts`: start resolution (typed, followed, none); X is the start; avoid list blocks; every-jump fallback reasons (no path, over 50, over 200 for n targets).
- `menunav.test.ts`: next and previous across groups with wrap, skipping separators; disabled rows focusable; type-ahead; submenu open and back; drill-in when there is no room.
- `shortcuts.test.ts`: modifier at press to entry; drag never runs; empty ground does nothing; setting off gives a plain pick; disabled entry gives its reason and no call; no shortcut character gives its toast.
- `sendflow.test.ts` additions: a send with explicit targets leaves `ticked` and prefs alone; all online capped at 20 with the rest offered; undo capture and grouping by previous route; undo with no previous route; every-jump undo re-finds its path; busy guard; the restored route is recorded.
- `sendresult.test.ts` additions: toast summaries (one, many, partial, fell back, over 20, left out offline).
- Offline rule: `characters.test.ts` (an unreadable window list is not offline), `sendflow.test.ts` (Undo skips offline), `menu.test.ts` (offline child disabled with its reason, group detail "2 of 3 online" and the all-offline reason, nothing disabled without the windows grant), `sendtargets.test.ts` (group online members and offline ids), `menuactions.test.ts` (Ctrl+click and `sendChar` on an offline id make no call; a group send omits the offline member and writes no `sent:v1` for it), `menu-view.test.ts` (offline child `aria-disabled`, Enter makes no call).

Plugin e2e (`host/src/testmode-mapplugin.ts`, `MPL-*`; real input through `sendInputEvent`, which earns credits; a page-made event earns none):

- `MPL-menu-open`: a real right press on a drawn system opens the menu: header names the system, the four route entries in order with their hints; Escape closes and focus returns.
- `MPL-menu-empty`: right press on empty ground and on a Regions list row opens nothing.
- `MPL-menu-keys`: search pins a system, Shift+F10 opens the menu; arrows, Right into the character submenu, Left back, type-ahead, Enter on "Route to" draws the route (rows present). The ContextMenu key too.
- `MPL-menu-edge`: near the right and bottom edges the menu stays inside the stage; in a short pane it scrolls; in a narrow pane the submenu drills in.
- `MPL-shift-click`: draws the route (route pixels, rows), makes no host send.
- `MPL-ctrl-click`, `MPL-ctrl-shift-click`: with the host test double of `esi.setWaypoints` and fixture characters (planned in the route-esi spec, section 7): exactly one call with the expected ids, `[X]`, `clearOtherWaypoints: true`; the toast text. Where the double does not exist yet these steps prove the page only and say SKIP for the call.
- `MPL-ctrl-drag`: Ctrl+drag pans and sends nothing.
- `MPL-shortcuts-off`: with the setting off, Ctrl+click pins like a click.
- `MPL-toast-undo`: Undo makes one call with the previous route (with the double).
- `MPL-menu-theme`: the menu and toast draw in both themes with the theme's tokens.

Needs a real send in the game (no automated substitute):

- Ctrl+click puts the route into the followed character's autopilot; in Active mode, into the active window's character.
- Ctrl+Shift+click with three or four clients: all receive it; how long it takes.
- What ESI and the game do with a waypoint sent to a character that is not logged in (question 2 of section 15): answered by a manual test on 2026-11-10: the game ignores the route and the old route stays. The map never sends to an offline character (section 15).
- Undo puts the earlier route back in the game.
- On KDE (Plasma 6.8.1, Wayland) and on Windows: right press, Shift+F10, the ContextMenu key, Ctrl+click, Ctrl+Shift+click and Shift+click all reach the map.

## 13. Size and order of work

Size: M (plugin only: the menu tables and model, the menu view, the context, shortcuts in the engine's pick path, the toast, targets and Undo in the send model, one setting, unit tests, about ten `MPL` steps).

Order: (1) the questions of section 15 are answered and the board is final; (2) pure logic and unit tests (menu, context, nav, shortcuts, send targets, undo), no board needed; (3) after the board: menu view, toast, canvas focus, setting, e2e, README; (4) review of the whole diff before any merge.

## 14. Design choices

1. A table-driven menu; shortcuts are a column of the same table.
2. Plugin-only; HTML menu, not native.
3. Alt, Meta and middle click unassigned; a plain click unchanged.
4. A modifier click never navigates or pins; on empty ground it does nothing.
5. Destination-only sends do not depend on the map's route; every-jump falls back to the destination with a reason.
6. Menu and shortcut sends do not change the panel's saved targets.
7. Groups are host groups only (the only ones the map can read).
8. Over 20 targets: the first 20, and a button for the rest.
9. Undo groups targets by their previous route; one button per distinct route.
10. The toast lives at the bottom left; success hides after 12 s, failures stay.
11. Tab moves inside the menu like the arrows, following the host menu, not closing it.
12. v1 entries appear for a system target only; the other target kinds are in the context for later rows.
13. Collapse threshold 4 per group, top-level limit 12 rows, submenu depth 1.

## 15. Questions and answers (options; recommendation first)

1. Which character does Ctrl+click send to? (a) The character the map follows, or in Active mode the active window's character. Recommended: it is already visible on the map and in the Characters box, and Active mode makes it "the client I am looking at". (b) A shortcut character chosen once in the character submenu. (c) The last character used from the menu.
2. What is "all"? (a) Every character with an EVE window open, at most 20. Recommended for multiboxing; the real send must still show what ESI does for a logged-out character. (b) Every character the map sees.
3. Confirm before sending? (a) No; Undo in the result. Recommended: the menu is already two steps and the shortcuts exist to be fast. (b) Confirm only for "all" with more than N characters. (c) Always confirm.
4. Click shortcuts on by default? (a) On; the menu shows each shortcut and the setting turns them off. Recommended. (b) Off until switched on in Settings.
5. Groups: (a) host groups (Settings, Characters) only. Recommended for now. (b) Also the multi-client plugin's cycle groups: needs that plugin to offer a service and the map to consume it (consent), a separate item.
6. Shift+click: (a) Route to X (draw only). Recommended: safe, no game change. (b) Leave it unassigned.
7. Other plugins' entries: (a) plugin-internal now, decide later. Recommended. (b) Design path B (host API minor) now.

**Answers:** 1 (a) the followed character, or in Active mode the active window's character; 2 (a) every character with an EVE window open, at most 20 (test result of 2026-11-10 and the decision of 2026-11-11: see "Question 2 result" below); 3 (a) no confirmation, Undo in the result; 4 (a) shortcuts on by default, the setting turns them off; 5 (a) host groups only; host groups should also be available by default in the multi-client plugin (a separate item, not part of this menu); 6 (a) Shift+click = Route to X, draw only; 7 (a) plugin-internal now, decide later. Board `plugins/map/design/board-route-menu-2026-11-03.html` is final.

**Question 2 result (manual test of 2026-11-10).** A route sent to a logged-out character was ignored by the game: the character kept its earlier route, while the map reported success and recorded the route. Decision (a): the map never sends to an offline character. "Online" means an EVE client window carries the character id (`CharactersFeed.rows()`); without the `windows` grant every row reads online and nothing changes. Offline rows in the character submenu are disabled ("offline. Log in to send"); Ctrl+click on an offline followed character shows a toast and makes no call; a group send goes to its online members and the toast names the others; a group with nobody online is disabled. Known limit: a client running on another PC is not in the window list, so the map cannot send to a character that plays there. Fail-open: when the window list cannot be read (`windows.list()` fails at start), the feed reports every row online instead of offline, so nothing is blocked; the same rows feed the Characters box, the Regions cards and the portraits, where a logged-out character then reads "In X" instead of "Offline. Last in X" until a window event or a refresh makes the list known. Not covered here: the Route panel's character picker (`src/pages/send-view.ts`) reads no online state; the same rule applies there as a separate task that needs a board.
