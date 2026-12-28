# Multi-client: host character groups by default, design

This is the design for showing EVE-Cyno's character groups as cycle groups in the Multi-client plugin. It is a record of how the feature was designed; it was written before the build.

Date 2026-11-06. Code checked at that date. Plugin `dev.evecyno.multiclient` 0.0.1 (`engines ^1.2`), host plugin API 1.14.0 (`packages/plugin-api/package.json:3`). Board to change: `plugins/multiclient/design/plugin-multiclient-settings-html-2026-11-03.html`. The open questions of section 10 are answered (see "Answers" there).

## 1. Intent

The requirement (2026-11-06): host groups should be available by default in the multi-client plugin. The user makes character groups once in EVE-Cyno (Settings > Characters). Today the multi-client plugin cannot see them and has its own cycle groups, so the same sets are made twice. Goal: every host group shows up in the plugin without setup, ready for Next and Previous hotkeys, while the plugin's own cycle groups, their order editing (as in EVE-O Preview) and the clients that are not in the vault keep working.

## 2. What exists (checked in the code)

### 2.1 Plugin cycle groups: storage

- Shape: `CycleGroup { id, name, members: CharKey[], forward: string[], backward: string[], includeLogin }` (`plugins/multiclient/src/logic/types.ts:11`). A `CharKey` is the 32-hex window key (`types.ts:4`, `logic/ids.ts:4-6`), not an EVE character id.
- Groups live inside each profile: `Profile.groups` (`types.ts:19`), so they are per profile, stored under `profile:<id>` (`logic/storekeys.ts:9`) in `eveCyno.storage`. Profiles are written at once, layouts and names debounced (`app/store.ts:1-2`).
- Limits: 10 groups per profile, 64 members per group, 4 chords per action, 64 chords per profile in all (`logic/limits.ts:1`). Group ids are `newProfileId` values, `[A-Za-z0-9_-]{1,16}` (`ids.ts:16-19`, `logic/profile.ts:24-29`).
- Validation: `migrateProfile` rebuilds every group (`profile.ts:131-140`); the chord budget is shared by groups and every other binding and is spent in field order: groups, then activate, login cycle, minimize all, hide, focus urgent (`profile.ts:132-153`). A top-level key it does not know is dropped and counts as a change (`profile.ts:94`, `section` at `profile.ts:47-51`). Precedent for adding a field without a version bump: `focusUrgent` and `look` read as their default when absent and are not a change (`profile.ts:152-153`, `161-162`).
- `includeLogin` is stored but dead: the settings view omits its row on purpose (`pages/settings-view.ts:5`).

### 2.2 Plugin cycle groups: editing (settings view)

- Drawn by `groups()` (`settings-view.ts:354-380`): name input, "Delete group", "Members, in cycle order" list, "Add a character…" select, Next and Previous chord chips, the "Use Shift+X / Shift+Z" suggestion when a group has no chord (`settings-view.ts:374`), "New group" with the "10 of 10 groups" badge (`settings-view.ts:379-380`).
- Flows: New group appends `Group N` with a new id (`settings-view.ts:649-655`); Delete (`:656`); Suggest (`:657`); rename on change (`:757`); add a member at the end, at most 64 (`:758-763`); move up, down, remove (`:699-720`); drag the handle to reorder (`:821-860`). Actions bind to group ids and member keys as last drawn, not positions (`settings-view.ts:106`, `:204-205`).
- The member select lists every character the plugin knows: remembered names plus listed windows (`app/app.ts:147-153`, names learned from windows by `store.noteNames`, `app/store.ts:551-552`). These come from window titles, so they include characters that are not in the EVE-Cyno vault.
- An empty group reads "No members. This group cycles through every client." (`settings-view.ts:362`).

### 2.3 Plugin cycle groups: use

- Hotkey ids are positional: `g<n>.f<i>` and `g<n>.b<i>` over `p.groups` (`logic/hotkeys.ts:94-97`); priority is each group's forward then backward chords in group order, then activate, login cycle, minimize all, hide, focus urgent; at most 64 are registered (`logic/hotkeys.ts:110-122`); `parseBindingId` reads them back (`logic/hotkeys.ts:125-128`). The host accepts ids matching `^[a-z][A-Za-z0-9.-]{0,63}$` (`host/src/hotkeys.ts:30`).
- `register` builds the binding list from the profile when its turn comes and makes no host call when the list is the same as the last one registered (`app/hotkeys.ts:62-64`, signature check `:86-88`). On the desktop portal path one register can show a system dialog and take minutes (`app/hotkeys.ts:54-55`).
- A press runs `nextInCycle` over `p.groups[act.group].members` with a fresh window list (`app/hotkeys.ts:149-153`, `focusWith` `:159-170`).
- Order rules (`logic/cycle.ts:29-66`): the next window comes from the active window, never a press counter; offline and skipped members are passed over; a character outside `members` is never focused; an empty `members` cycles every client window in window-id order (`cycle.ts:37-48`). "Skip now" is session-wide and applies to every group (`cycle.ts:75-80`, text at `settings-view.ts:351`).
- Overlay and badge pages do not read groups. Outside the settings view `p.groups` is read twice at run time: by `buildBindings` when chords are registered (`logic/hotkeys.ts:94`) and by the press dispatch (`app/hotkeys.ts:150`). Groups do not change thumbnail placement.
- Export and Import carry groups; member keys are matched by character name on import (`logic/transfer.ts:22`, `:72`, `:80`, `:302-306`).

### 2.4 The plugin's grant

- `plugin.json:10`: `windowThumbnails`, `hotkeys`, `overlays`, `files`, `gameEvents`, `notifications`. No `characters`. `test/manifest.test.ts:11-12` asserts exactly that (and `characters === undefined`).
- Without `characters` the `eveCyno.characters` namespace is absent (`packages/plugin-api/src/index.ts:1045-1046`, `host/src/namespaces.ts:27`), so `characters.groups()` and `characters.list()` cannot be called today.
- Windows: every plugin gets `key`, an opaque per-plugin id of the character (`index.ts:338-342`), computed as an HMAC of the character name (`host/src/windowsview.ts:19-23`); this plugin also gets the `character` name because it cannot send data out (`windowsview.ts:73-74`, `:86`); `characterId` comes only for a vault character the grant allows (`index.ts:349-350`, `windowsview.ts:87-88`), and only while the host knows the vault: its name-to-id map is null while unknown, and then no window has `characterId` (`windowsview.ts:56-57`). With `characters` granted and the vault known, a window therefore links a `CharKey` to an EVE character id.
- Adding `characters` adds no way out (`canSendOut`, `windowsview.ts:73-74`), so the storage reset at the update does not fire (`host/src/reset.ts:21-23`); names keep flowing.
- Adding it is an escalation: the next start asks when the delta is not empty (`host/src/grants.ts:522`); the prompt lets the user allow it for selected characters only (`grants.ts:554-556`; kept narrowed for the same manifest, `:478`). Deny records the manifest version as denied and the plugin stays disabled (`grants.ts:528-537`). Bundled plugins keep version 0.0.1 across manifest changes (`plugin.json:4`), so a Deny also holds for every later build: the whole plugin (thumbnails, hotkeys, statuses) stays off until the user asks again from the Home tile or with Edit permissions on the Privacy page (`reconsider`, `host/src/loader.ts:526-539`; `host/src/hostui/home.ts:208-210`, `host/src/hostui/settings-privacy.ts:108-112`). The update prompt says so ("If you do not allow it, the plugin stays off until you do.", `host/renderer-src/prompt.ts:171`). Precedent in this plugin: `files` was added through the update prompt (`plugins/multiclient/README.md:31`). This trap was decided on once before: background is pre-granted for bundled plugins so that a Deny cannot disable the map (`docs/platform-notes.md`; the `bundled` argument of `basisOf`, `grants.ts:466-484`). No such rule covers `characters` (open question 2, options e and f).
- **A Characters revoke wipes the plugin's data.** `characters` is a revocable kind (`grants.ts:36`, `declaredKinds` `:40-43`), so the update gives Multi-client a Characters row on the Privacy page, which it does not have today. Unlike the other kinds, a Characters revoke first wipes the plugin (`revokeNow`, `grants.ts:606-611`; `loader.ts:736-746`, wipe mode `revoke`): `wipePlugin` (`host/src/reset.ts:64-69`) replaces the plugin's storage with `filterStorage` (`reset.ts:29-38`), which keeps only `__settings` and the `__overlays` positions under host-issued keys, and clears the plugin's web partition. The wipe does not look at the way out: a plugin that cannot send data out is wiped too. For Multi-client every own key goes: `profiles:index`, `active-profile`, `names`, `status-settings`, every `profile:<id>` and every `layout:*` (`logic/storekeys.ts:4-11`). That is all profiles, own groups, all hotkeys, layouts, statuses settings and remembered names, not only the linked overrides; only the four global settings (`__settings`) and the remembered spots of character thumbnails (`__overlays` pairs under host-issued keys) stay. The Privacy confirm already says so ("Multi-client is reset: it could see character names, so it starts again with its data cleared.", `host/renderer-src/settings-privacy.ts:150-160`); Export is the only way to keep a copy.
- With `selected` the wipe is the same, and the pick cannot be changed later without it: Edit permissions asks again only for revoked or denied parts (`hostui/settings-privacy.ts:105-113`, `allowNow` `grants.ts:661-669`), so a new pick means Revoke (the wipe), then Edit permissions.

### 2.5 The host group model

- Shape `{ id, name, characterIds }`, file `groups.json` in the user data (`host/src/groups.ts:8`, `host/src/main.ts:361`). Ids `g1`, `g2`, …, never reused, also after a removal and a restart (`groups.ts:26`, `:46-52`), except after a corrupt file is quarantined, when the store starts empty and ids may repeat (`groups.ts:30`).
- Rename keeps the id (`groups.ts:54`). Remove drops the group; its characters fall into the host UI's virtual "Characters" group (`host/src/characters/model.ts:173-177`), which `characters.groups()` never returns (it reads the store, `host/src/hostapi/methods.ts:157`).
- Each character in at most one group: true for every UI path. The host UI's only membership change is `groups.move` (`host/src/hostui/characters.ts:104-110`), and `moveMember` takes the character out of every other group (`groups.ts:58-69`). Not enforced by the store itself: `setMembers` (`groups.ts:56`, used only by test modes, `host/src/testmode-settings.ts:87`) and the file load (`groups.ts:36-40`) accept a character in two groups.
- Members are ordered: the order the characters were moved in (`moveMember` appends, `groups.ts:64`). The host shows them in that order (`host/renderer-src/settings-characters.ts:148`) and has no reorder operation (`hostui/characters.ts:101-110`: create, rename, remove, move). The plugin cannot set the order either: plugins only read groups (`groups.ts:1-2`). Groups are listed in creation order; neither the host UI nor a plugin can reorder them.
- No limit on the number of groups; at most 1024 members each (`groups.ts:13`). A vault removal prunes the member everywhere (`groups.ts:71-80`).
- What a plugin gets (`methods.ts:152-160`): each group narrowed to the characters the plugin may see and the vault holds; a group with none of them is left out, so a plugin cannot tell "deleted" from "emptied" from "not visible to me". The list comes from cynod `vault.list` (`methods.ts:100-105`), so the call fails while the vault cannot be read; at app start `vault.list` often fails while the keychain probes (`groups.ts:101-102`), so the first `characters.groups()` and `characters.list()` of a session can fail.
- Change events: none for plugins. `CharactersNamespace` has `list`, `groups`, `portrait` only (`index.ts:143-155`). The host has an internal `onChange` (`groups.ts:82`, used by `characters/model.ts:96`). `windows.onChanged` fires on any change of the window list, active switches and moves included (`host/src/oswindows.ts:181`), so it is a poor trigger for a groups read. Precedent for a refresh on page show: the map (`plugins/map/src/pages/main.ts:83`).

## 3. Options

"Linked" means the plugin reads `characters.groups()` and follows it. All options except (b) need the `characters` permission (section 2.4): a Deny at the update turns the whole plugin off, and a later Characters revoke on the Privacy page wipes all the plugin's data. Open question 2 lists the options, among them a host rule for the Deny (e) and an API path with no `characters` permission (f).

| | (a) Linked, read-only | (b) Seeded once as copies | (c) Linked, plugin overrides by host id | (d) Host groups replace plugin groups |
|---|---|---|---|---|
| Rename in host | Follows | Not followed | Follows | Follows |
| Delete in host | Group vanishes with its hotkeys | Copy stays | Entry goes dormant: hotkeys and order kept, comes back if the group returns | Group and its hotkeys vanish |
| Membership change in host | Follows | Not followed | Follows; a new member is appended to the plugin order | Follows |
| Edit in plugin | Hotkeys only | Everything (it is a plain group) | Order and hotkeys; members and name only in the host | Hotkeys only |
| Hotkeys | Stored by host id | Normal | Stored by host id, per profile | Stored by host id |
| Order inside a group | Host order only (move order, not editable anywhere): cannot reorder like EVE-O Preview | Editable | Editable, per profile; "Use the EVE-Cyno order" resets it | Host order only: cannot reorder |
| Characters not in the vault | Only in plugin groups | Only in plugin groups | Only in plugin groups | Cannot be grouped at all |
| Members with no EVE window | Shown "Not running", passed over | Same | Same | Same |
| Migration | None | One seed write per profile; later host groups never arrive, or a re-seed duplicates | None; overrides are written only when the user changes something | Rewrite every profile; existing groups, empty-group-cycles-all and per-profile groups lost |
| "Available by default" | Yes, live | Only at the seed moment | Yes, live | Yes, only |
| Cost | M | S | M+ (between M and L) | L |
| Risk | Order regression against EVE-O Preview | Silent drift and duplicates | One more stored field; dormant-state wording | Data loss and lost features |

## 4. Recommendation and why

Option (c): host groups appear live in every profile as linked cycle groups, after the plugin's own groups. Name and members come from the host; the cycle order and the hotkeys are the plugin's, kept per profile by host group id.

- It is the only option that is "by default" and stays true later (a group made in the host next week shows up with no action), and keeps cycle-order editing, which the host cannot give: host order is move order and neither the host UI nor the API can change it (section 2.5).
- Host group ids are stable across rename and never reused (section 2.5), so keying overrides and binding ids by host id is safe; a temporarily absent group keeps its hotkeys instead of losing them.
- Nothing existing changes at the update: own groups, their ids, binding ids and hotkeys stay byte for byte; clients outside the vault stay groupable; no data migration. The cost is the `characters` permission: a Deny in the update prompt turns the whole plugin off, and the new Characters row on Privacy clears all the plugin's data on Revoke (section 2.4, open question 2, whose options (e) and (f) remove these).
- (a) is (c) minus the order override and saves little code; (b) drifts on the first host edit; (d) loses data and features.

## 5. Behaviour of the recommendation

### 5.1 Data

- `Profile` gets an optional `linked: LinkedOverride[]`, `LinkedOverride { host: string; name: string; order: CharKey[]; forward: string[]; backward: string[] }`. `host` matches `/^g[1-9]\d{0,8}$/` (the host's id rule, `groups.ts:37`) and is unique in the list; `name` is the last host name seen (for labels and the dormant state); `order` is the user's cycle order (`charKeys`, at most `LIMITS.members`); `forward` and `backward` are chords.
- Cap (proposal): at most 32 entries (`LIMITS.linked`). `migrateProfile` keeps the first 32 valid entries and drops the rest as a change. The chord budget is spent in registration order: own groups, then `linked` in stored order, then activate and the other bindings (section 5.5), so `migrateProfile` reads `linked` between `groups` and `bindings`.
- Absent `linked` reads as `[]` and is not a change (the `look` / `focusUrgent` precedent). `v` stays 1. An entry exists only after the user records a chord or reorders; it is deleted when it has no chord left and its order is the host order ("Use the EVE-Cyno order", removing the last chord), and by "Forget group". A host group with no entry is drawn from defaults (host order, no chords). With 32 entries, a group with no entry has its order and hotkey controls off and shows a note (section 6.3).
- Shown list (proposal, open question 7): live groups in host order, at most `LIMITS.groups` (10) of them; a live group that has an entry is always shown, also past the tenth, so a registered chord is never hidden. Dormant entries follow the live groups, in stored order, and do not count toward the 10. Linked groups do not count against the 10 own groups.
- Downgrade: an older plugin version drops `linked` on its next save (`profile.ts:94`). Accepted: bundled plugins are not downgraded in normal use.

### 5.2 Reading the host

- One cached answer of `characters.groups()` plus `characters.list()` (names for members with no window); a read succeeds only when both calls do. Read: at start; when the settings page becomes visible (`visibilitychange`, as the map does); when the set of client keys in the window list changes (a client opened or closed, compared as a key set, not on every `windows.onChanged`); after a press of a linked group's hotkey, in the background. Single flight: a trigger during a read asks once more after it ends (the `pruneOnVaultChange` pattern, `groups.ts:111-128`).
- A failed read (vault locked or probing, `unavailable`, any error) keeps the last answer and is not "absent": no group goes dormant because of an error. It is retried on a bounded backoff (proposal: after 2, 5, 15, 30 and 60 s, then only on the next trigger); a trigger during a wait reads at once, and a success ends the backoff. Before any successful read there are no live linked groups.
- A press never waits for a read: it uses the cache and a fresh window list (as today, `app/hotkeys.ts:159-170`). Before the first successful read a linked press focuses nothing and starts a read. A host change made while the settings page is closed and no client opens or closes is therefore seen one press late at most.
- No `characters` namespace: the plugin runs without it after a Characters revoke on Privacy, and under question 2 (e) also after a Deny at the update (no entry exists then). Under question 2 (a) and (b) the revoke has already cleared its storage (section 2.4). Under (c) the storage is kept, so the plugin drops `linked` itself (the host ids and group names it got under the grant) at its first start without the namespace, one profile write per profile that has entries. No linked groups, no calls, and no linked bindings. Under (f) the read needs no `characters` namespace and this case does not arise.

### 5.3 Members and order

- `WindowLite` (`logic/types.ts:7`) gains `characterId?: number`, copied from `WindowInfo.characterId`.
- Resolution host id to `CharKey`: a listed window with that `characterId` gives its key; otherwise the remembered name (`store.names()`, key to name) equal to the name from `characters.list()` gives it, the name the window key is computed from (section 2.4). While the host's vault map is null no window has `characterId` (`windowsview.ts:56-57`), so every member resolves by name. A member with neither is shown by name with "Not running" and has no place in the cycle until its window opens.
- Effective order: the override `order` filtered to current members, then the members not in it, in host order. A member removed in the host drops out at once; the override keeps its key until the next save of that entry, so a quick move out and back keeps its place. Capped at `LIMITS.members`.
- Cycling uses `nextInCycle` with the effective keys. Guard in the linked dispatch: a linked group with no resolved key focuses nothing; it must never pass `members: []`, which means "every client" (`cycle.ts:37`) and stays so for own groups.
- "Skip now", "Not running" and duplicates follow the existing rules (`cycle.ts:50-65`). A character may be in a linked group and in an own group; they are independent.

### 5.4 Edge cases

| Event | Result |
|---|---|
| Host rename | New name at the next read; the read rewrites the entry's `name` (one profile write), so the labels follow at the register that write makes; id and override kept. |
| Host delete, host group emptied, or no member visible to this plugin (indistinguishable, section 2.5) | With no override: the group just leaves the list. With an override: dormant, "Not in EVE-Cyno now"; its chords stay registered, so the game does not get those keys, and a press does nothing; "Forget group" deletes the override and frees the keys. Same id back later: relinks by itself. |
| Host list shifts (a group before it leaves or comes back) | Nothing moves: binding ids carry the host id (section 5.5), so a press reaches the same group even while a portal register is still running. |
| Host member added | Appended at the end of the effective order. |
| Host member moved to another host group | Leaves this group, joins that one at its end. |
| Character removed from the vault | The host prunes it (`groups.ts:71-80`); it leaves the group. Its window, if open, still cycles in own groups. |
| Grant narrowed to selected characters | Groups narrowed by the host; groups with none left are absent (dormant if they have an override). |
| Characters revoked on Privacy | The host wipes the plugin's storage (section 2.4): every profile, own group, hotkey, layout and remembered name goes; the plugin starts again with defaults and no linked groups. Under question 2 (c) the storage stays and the plugin drops `linked` itself (section 5.2); under (f) there is no Characters row. |
| Corrupt `groups.json` quarantined, ids reused | A dormant override could attach to a new group with the old id; the user sees a different name and can Forget it. Rare; accepted. |
| More live host groups than shown | The first 10 in host order, plus any live group with an entry, are shown; a badge says how many of how many. |
| 32 entries stored | A group with no entry cannot get an order or a chord until one entry is forgotten or reset (note, section 6.3). |
| Chord budget (64) full | Linked chords come after own groups' chords and before the other bindings, so the overflow lines already drawn today name them. |
| Export | Writes `linked` with the rest of the profile. |
| Import | Per open question 8. Proposed: an entry is kept when this install's last host answer has a group with the same id and the same name (a restore on the same install keeps its hotkeys); its `order` keys are rewritten by name as members are; any other entry, and every entry when there is no host answer yet, is dropped and counted on the result line. |

### 5.5 Hotkeys

- New binding ids `h.<host id>.f<i>` and `h.<host id>.b<i>`, for example `h.g12.f0` (at most 15 characters, valid under `host/src/hotkeys.ts:30`); own groups keep `g<n>` unchanged. `parseBindingId` returns `{ kind: 'linked', host, dir }`; a press looks the host id up in the cached answer, never a position.
- Priority: own groups, then `linked` entries in stored order (dormant ones included), then the rest as today. Labels: "<stored name> next" / "<stored name> previous" (the existing `label` rule, `logic/hotkeys.ts:82-88`).
- The binding list is built from the stored profile only, never from the cached host answer. So the chords of every entry are registered from the start, while the vault is still locked, and a later read that changes no name builds the same list: `register` makes no host call (`app/hotkeys.ts:86-88`), and on the portal path no second dialog. Only a host rename (an entry `name` write) or a user edit registers again, as a profile change does today.

### 5.6 Migration

None. The update adds the `characters` permission; the first start asks (section 2.4). Allow: host groups show at once with no hotkeys. Deny: the whole plugin stays off, in every later build as well (bundled at 0.0.1), until the user asks again from the Home tile or Privacy (section 2.4). With question 2 (e), Deny keeps the plugin running without host groups and Characters reads as revoked on Privacy; with (f) there is no question at all.

## 6. UI for the board

Changes only `plugins/multiclient/design/plugin-multiclient-settings-html-2026-11-03.html`, Settings page. Nothing changes on the overlay board. Every class below exists on that board and in `static/main.css`; no new look.

### 6.1 Placement

A new section right after "Cycle groups" (`data-t="sec-groups"`): `<section class="mc-sec" data-t="sec-hostgroups">` with `.mc-sec-h`, `<h2>`, the `mc-scope` chip and a `<p>`.

- `h2`: "Character groups from EVE-Cyno"
- `mc-scope` chip (`data-t="hostgroups-scope"`): "From EVE-Cyno"
- `p`: "Groups you make in EVE-Cyno (Settings > Characters) show here, ready for Next and Previous hotkeys. Members come from EVE-Cyno; the cycle order and the hotkeys are kept per profile."

### 6.2 A linked group

Same markup as an own group (`.mc-grp` `data-t="group"`, `.mc-grp-h`, `.mc-grp-b`, two columns), with these differences:

- Name: `<input class="mc-inp" type="text" disabled>` with the host name, `aria-label="Group name, set in EVE-Cyno"`, `data-t="group-name"`. No "Delete group" button.
- Members: `.mc-mems` / `.mc-mem` as today with `member-handle`, `mc-mname`, `member-skipped`, `member-offline` ("Not running"), `member-up`, `member-down`. No `member-remove` button, no `.mc-memadd` select. In their place: `<p class="mc-note" data-t="hostgroup-members-note">Add or remove members in EVE-Cyno: Settings > Characters.</p>`.
- When the order differs from EVE-Cyno's: `<button class="mc-btn mc-sm" type="button" data-t="hostgroup-order-reset">Use the EVE-Cyno order</button>` under the list.
- Hotkeys column: identical (`group-forward`, `group-backward`, `chord`, `chord-record`, `chord-remove`, `group-suggest`, `.mc-resl` lines), with `data-bid="h.<host id>.f<i>"` / `"h.<host id>.b<i>"` (the board uses `h.g4.*` for "Mining fleet" and `h.g2.*` for the dormant "Old scouts").

### 6.3 States (exact texts)

| State | Markup | Text |
|---|---|---|
| No `characters` grant | `.mc-empty` `role="status"`, `mc-i-lock`, `data-t="hostgroups-nopermission"` | h3 "Character groups need the Characters permission"; p "EVE-Cyno can pass this plugin the character groups you made in Settings > Characters, so you can cycle through them here. Allow Characters for this plugin in EVE-Cyno’s plugin settings." |
| Granted, no group visible | `.mc-empty .mc-empty-flush`, `mc-i-info`, `data-t="hostgroups-empty"` | h3 "No character groups yet"; p "Make a group in EVE-Cyno (Settings > Characters) and it shows here, ready for hotkeys." |
| Read failed, nothing cached | `.mc-empty`, `mc-i-warn`, `data-t="hostgroups-error"`, plus `<button class="mc-btn mc-sm" data-t="hostgroups-retry">Retry</button>`. Under it each stored entry, in stored order, as a group with its stored name: the dormant body (next row) with its hotkeys column, but no `hostgroup-gone` badge, no Forget and no dormant note, since the group may still be in EVE-Cyno. Its chords are registered from the start (section 5.5), so they are shown and can be removed here. | h3 "Character groups could not be read"; p "EVE-Cyno could not list your character groups (the character vault may be locked). They show again when it can be read." |
| Read failed, cached list shown | `<p class="mc-res" role="status" data-state="err" data-t="hostgroups-res">` with `mc-i-warn` | "Character groups could not be read just now; this is the last list." |
| Dormant group | in `.mc-grp-h`: `<span class="mc-badge" data-t="hostgroup-gone">Not in EVE-Cyno now</span>` and `<button class="mc-btn mc-danger" data-t="hostgroup-forget">` with `mc-i-x` "Forget group"; under the head `<p class="mc-note" data-t="hostgroup-gone-note">`. Body: the members column holds `<h3>Members, in cycle order</h3>` and `<ul class="mc-mems" data-t="group-members">` with one `<li class="mc-empty-line" data-t="hostgroup-members-unknown">` (the empty-group pattern, `settings-view.ts:362`): "Members show when EVE-Cyno lists this group." No member rows (the plugin does not know who is in it now), no order controls, no members note; the hotkeys column as in 6.2. | "This group was deleted or emptied in EVE-Cyno, or this plugin may not see its members. Its hotkeys and order are kept and come back with the group. Until then its hotkeys stay taken: the game does not get those keys, and a press does nothing." |
| More live groups than shown | `<div class="mc-add">` after the last group holding `<span class="mc-badge" data-t="hostgroups-limit">` (the wrapper of the own groups' `groups-limit` badge, `settings-view.ts:380`) | "<shown> of <N> groups shown" (N = the live groups this plugin sees; the board shows "10 of 12 groups shown") |
| 32 entries stored | `<p class="mc-note" data-t="hostgroups-full">` under the section head. A group with no entry: `member-up`, `member-down` and every `chord-record` carry `disabled`, dragging does nothing, and it has no `group-suggest` row and no `hostgroup-order-reset`; groups with an entry are unchanged. The board draws one such group ("Haulers"). The board keeps the existing handle `aria-label` pattern; the build gives a handle that cannot drag no drag wording. | "At most 32 character groups keep their own order or hotkeys. Forget a group that is not in EVE-Cyno now, or clear the hotkeys and the order of one, to free a place." |
| Import dropped linked entries | one more sentence on the existing `backup-res` line (text for open question 8, option a) | "Hotkeys and order of 1 character group from EVE-Cyno were not imported: this EVE-Cyno has no matching group." (count and plural follow the number) |
| Read-only profile | as today (`.mc-root[data-state="readonly"]`) | none new |

New `data-t` hooks for the board's hook list: `sec-hostgroups`, `hostgroups-scope`, `hostgroups-nopermission`, `hostgroups-empty`, `hostgroups-error`, `hostgroups-retry`, `hostgroups-res`, `hostgroups-limit`, `hostgroups-full`, `hostgroup-members-note`, `hostgroup-order-reset`, `hostgroup-gone`, `hostgroup-gone-note`, `hostgroup-forget`, `hostgroup-members-unknown`. The board draws the section once with two groups (one reordered, one dormant) and each state once.

Also change the "Cycle groups" `p` to: "Each group has its own members, order and next/previous hotkeys. A hotkey switches one client per press. Groups made in EVE-Cyno are listed below." (copy change on an existing element).

## 7. Host and plugin API impact

- Plugin API: none with (a) or (a)+(e); (f) is an API minor (section 10). `characters.groups()` and `characters.list()` (since 1.0.0-beta.3, `packages/plugin-api/README.md:408-413`) and `WindowInfo.characterId` cover it; `engines` stays `^1.2`.
- Host: none for option (c) as proposed. Open question 2 (c) and (e) would each be a host change, and (f) a host change plus a plugin API minor; each is its own item (section 10).
- Manifest: `permissions.characters: "all"`. No way out is added (no reset at the update); the update shows the escalation prompt. `test/manifest.test.ts:11-12` changes with it; "manifest has no way to send data out" stays.
- Plugin README: the permission list gains "`characters`: lists the character groups you made in EVE-Cyno so they can be cycle groups here; the plugin sees the name and id of the characters you allow. Revoking Characters on the Privacy page resets Multi-client: all its profiles, groups, hotkeys and layouts are deleted (export a backup first); only the four general settings (snap, zoom on hover, zoom factor, hide delay) and the remembered spots of character thumbnails stay."
- A later nicety, not needed: a `characters.onGroupsChanged` event (an API minor) would replace the read triggers of 5.2. Not proposed now.

## 8. Tests the build must write

All plugin tests in `plugins/multiclient/test/`, run with `node --test 'plugins/multiclient/build/test/*.test.js'` inside the memory cap.

1. `linked.test.ts` (new pure module `logic/linked.ts`):
   - "effective order keeps the override and appends new host members in host order"
   - "a member removed in the host leaves the cycle at once"
   - "a host rename changes the label, not the override"
   - "an absent group with an override is dormant; without one it is not listed"
   - "a failed read keeps the last answer and makes nothing dormant"; "groups() works and list() fails: the read failed"
   - "at most 10 live groups shown, the first in host order; a live group with an entry is shown past the tenth; dormant entries follow and do not count; the count of the rest is reported"
   - "resolution: window characterId first, then remembered name; unresolved members are shown, not cycled"
   - "with the host's vault map null (no window has characterId) every member resolves by name"
2. `hotkeys-app.test.ts` (dispatch): "a linked group with no resolved member focuses nothing (never the every-client ring)"; "an own group with no members still cycles every client" (`cycle.test.ts` stays as it is).
3. `hotkeys.test.ts`: "linked ids are h.<host>.f<i> / h.<host>.b<i>; own g<n> ids unchanged"; "priority: own groups, linked entries in stored order, activate, …"; "the 64-chord budget is shared"; "parseBindingId reads h.<host> ids and rejects h<n> ids"; "the binding list is the same with and without a host answer".
4. `profile.test.ts`: "a profile without linked reads [] and is not a change"; "linked entries are validated (host id rule, unique host, order keys)"; "more than 32 entries: the first 32 are kept, a change"; "the budget is spent groups, then linked, then bindings: a full budget drops a linked chord before an activate chord".
5. `transfer.test.ts`: "export writes linked"; import per open question 8 (proposed: "an entry with the same host id and name is kept, its order rewritten by name; others, and all with no host answer, are dropped and counted").
6. `hotkeys-app.test.ts` / `mainapp.test.ts`: "linked chords register at start while the vault is locked, before any read succeeds"; "groups are read at start, on page visible, on a client key-set change and after a linked press, not on every window change"; "single flight"; "a failed read retries on the backoff, stops after the last step, and a trigger during a wait reads at once"; "a later read with no rename makes no second register call"; "a host rename rewrites the entry name and registers once"; "a press after the host list shifts goes to the group with that host id, also while a register is running"; "a press does not wait for a read"; "no characters namespace: no calls, no linked groups, no linked bindings".
7. `settingsview.test.ts`: each state of 6.3; a linked group has a disabled name, no remove button, no add select; "Use the EVE-Cyno order" shows only when the order differs and deletes an entry with no chords; Forget deletes the override; with 32 entries the controls of a group with no entry are off and it has no suggestion; a dormant group's members column holds only the `hostgroup-members-unknown` line; a failed read with nothing cached lists every stored entry by its stored name with its chords.
8. `design.test.ts`: the new hooks, texts and `data-bid` values match the new board snapshot byte for byte.
9. `manifest.test.ts`: permissions are the six plus `characters: "all"`; still no way out.

Check after the build: a headless test-mode run that the update prompt shows "See all your characters" for Multi-client and that a host group appears in the plugin page; and the Privacy revoke outcome per the answer to question 2: with (a) or (b), Revoke Characters for Multi-client shows the reset note and the plugin starts with no profiles beyond the default; with (c), its storage is kept. With (e): Multi-client keeps running after a Deny. With (f): the update shows no prompt for Multi-client.

## 9. Size and order of work

Plugin-only, size M+ (between M and L).

1. Board: draw section 6 on the settings board (final before the port).
2. `logic/linked.ts`, the `linked` profile field and its cap, migrate and transfer, `WindowLite.characterId`, with tests 1, 4, 5.
3. Hotkeys: ids, priority, dispatch with the guard, with tests 2, 3.
4. App: the cached reads, triggers and backoff, with test 6.
5. Settings view port from the final board, with tests 7 and 8.
6. Manifest, README, permission note, test 9; one clean-up commit if anything touched is stale.

Question 2 (c) or (e), if chosen, is a separate host item before step 6. (f) is a host and API item before step 2: it changes the read (5.2) and the member resolution (5.3), so the manifest change of step 6 drops out.

## 10. Questions and answers (options; recommendation first)

1. Which model (letters as in the section 3 table)? (c) Linked groups with plugin-side order and hotkeys per profile. Recommended: live, keeps order editing, no migration. (a) Linked, read-only order. (b) Seed copies once. (d) Replace plugin groups with host groups.
2. Permission. The `characters` permission brings two traps (section 2.4). The Deny trap reaches every existing user at the update: one Deny (or "Don't allow") turns the whole plugin off, thumbnails, hotkeys and statuses included, and holds for every later build at 0.0.1 until the user asks again from the Home tile or Privacy. The wipe reaches only users who later revoke Characters on Privacy, whose confirm warns first (`host/renderer-src/settings-privacy.ts:160`); Export keeps a copy. The Deny trap was decided on once: background is pre-granted for bundled plugins so that a Deny cannot disable the map (`docs/platform-notes.md`). Recommended: (a)+(e). Letters match the other sections.
   - (a)+(e) Recommended. It is the smallest option: it removes the Deny trap that reaches every user at the update, and it matches the bundled-plugin Deny precedent (`docs/platform-notes.md`). The wipe only hits a user who chooses Revoke after the Privacy warning. (a) is the plugin side: ask for `characters: "all"`; the README and the permission note state the wipe; the user can still narrow to selected characters in the prompt. (e) is a host item: in the update prompt of a bundled plugin, a Deny keeps the plugin running and leaves Characters revoked; the user can allow it later with Edit permissions on Privacy. Scope: only a kind the old grant did not hold at all (here `characters`); a widening of a held kind (`delta()`, `host/src/grants.ts:123-131`) keeps today's Deny. Cost: size S (proposal); it is its own host item, with its own spec and review. Open points for that item: the widening case, a `selftest-grants` check, and the Privacy label for a kind the user denied (today it reads "Revoked by you").
   - (f) Removes both traps. The plugin gets host groups through a new `windows.groups()` (proposal name) under the existing window grant, with no `characters` grant, so the user sees no Characters row, no update question, no Deny and no wipe. Each group comes with its id, name and members as `{ key, name }`, where `key` is this plugin's window key, never a character id, and only for a plugin that cannot send data out (the rule that gives `WindowInfo.character`, `host/src/windowsview.ts:73-74`). Scope and cost: a plugin API minor (1.15.0, proposal) and a host change, size M (proposal); it is its own host and API item, with its own spec and review, which this feature waits for; the `hostgroups-nopermission` state and `WindowLite.characterId` go, and members resolve by key. Open points for that item: the names reset also covers stored group names (`host/src/reset.ts:14-15`, `couldSeeNames` counts `flags.windows`); no per-plugin switch to hide groups; the read fails while the vault is locked.
   - (a) alone. Ask for `characters: "all"`; the README and the permission note state the wipe. Cost: plugin only; both traps stay, so on its own it is not recommended. The user can still narrow to selected characters in the prompt.
   - (b) Ask for `selected`. Cost: as (a), and a new pick is only possible through Revoke (the wipe), then Edit permissions, so the wipe becomes routine.
   - (c) Host item: a Characters revoke does not wipe a plugin that cannot send data out (`canSendOut` false): `revokeNow` (`grants.ts:606-611`) skips `hooks.wipe`, or `wipePlugin`/`filterStorage` (`reset.ts:29-38`, `:64-69`) keep its storage in mode `revoke`; the Privacy confirm (`settings-privacy.ts:150-160`) and the host tests change with it. Cost: a host and privacy-model change with its own review; removes the wipe, not the Deny trap.
   - (d) Ask for nothing and drop the feature. Cost: none; no host groups in the plugin.
3. A host group deleted or emptied while it has hotkeys here: (a) keep it dormant with its hotkeys until "Forget group" or until it returns; its chords stay registered meanwhile, so the game does not get those keys. Recommended: an emptied group is often a short step while moving characters around, and the dormant note says the keys are taken. (b) Drop it with its hotkeys at once. (c) Keep it dormant but unregister its chords until it returns (the keys reach the game; one more register each time it comes and goes). Cost: the binding list then depends on the cached host answer, against the rule of section 5.5. At start no group is known, so either every entry registers and the dormant ones go after the first read (a second register, on the portal path a second dialog), or no entry registers before the first read succeeds and live linked chords are missing at start, the gap that section 5.5 closes. (d) Turn it into an own group (copy).
4. Order and hotkeys of a linked group: (a) per profile, like own groups. Recommended. (b) One set for all profiles.
5. Where linked groups show: (a) their own section after "Cycle groups". Recommended: no mixing of editable and host-owned members. (b) Mixed into "Cycle groups".
6. "Copy to my groups" on a linked group (an editable copy with its own members): (a) not now. Recommended: keeps the first build small; the user can make an own group. (b) Add it now.
7. How many live host groups show (the user cannot reorder host groups; they list in creation order): (a) 10, the first in host order, plus any group that has hotkeys or an order here, with a "<shown> of <N>" badge. Recommended: same cap as own groups, and nothing with a registered chord is ever hidden. (b) All of them, no cap. (c) 10 the user picks (needs a picker that is not on the board).
8. Linked entries in an imported backup: (a) keep an entry whose host id and name match a group of this install, drop the rest and say how many. Recommended: a restore on the same install keeps its hotkeys; another install's `g1` rarely has the same name, and a wrong match shows its name and can be forgotten. (b) Drop all linked entries and say so. (c) Keep all; one that matches nothing stays dormant.

**Answers:** 1 (c) linked groups with plugin-side order and hotkeys per profile; 2 (a)+(e): the plugin asks for `characters: "all"` and the README and permission note state the wipe, and the host item (e) comes first (a Deny in a bundled plugin's update leaves Characters revoked and keeps the plugin running; only a kind the old grant did not hold at all; its own spec and review, open points as listed under (e)); 3 (a) a deleted or emptied host group stays dormant with its hotkeys until "Forget group" or until it returns; 4 (a) per profile; 5 (a) their own section after "Cycle groups"; 6 (a) no "Copy to my groups" now; 7 (a) 10 in host order plus any group with hotkeys or an order here, with the "<shown> of <N>" badge; 8 (a) an imported entry is kept when its host id and name match a group of this install. Order of work: the host item (e), then the plugin build of section 9.
