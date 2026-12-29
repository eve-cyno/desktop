# EVE-Cyno desktop: user guide

EVE-Cyno is a community-built companion app for EVE Online on Windows and Linux. It never sends input to a game client and never
reads its memory. Its live thumbnails of your own EVE windows are display-only: on Windows the system draws them (DWM thumbnails);
on Linux EVE-Cyno captures the EVE window as a live video with the desktop's standard screen-capture API (the way screen sharing
works) and only shows it in its own windows. The frames are never analysed, stored or given to plugins.

EVE-Cyno is a free beta: anyone can download it at https://desktop.eve-cyno.dev, without an invitation. The files live under
`https://downloads.eve-cyno.dev/desktop/<version>/`: `EVE-Cyno-<version>-setup.exe` for Windows and `EVE-Cyno.AppImage` for Linux.

## Install on Windows

1. Download `EVE-Cyno-<version>-setup.exe` and, for a first install, check it (see "Check a download" below).
2. Run it. The installer is not code-signed, so Windows SmartScreen may stop it with "Windows protected your PC": choose
   "More info", then "Run anyway".
3. The installer installs for your Windows user only and needs no administrator rights. It asks where to install; the suggested folder is
   in your user profile (`%LOCALAPPDATA%\Programs`). Pick a new or empty folder, or keep the suggested one. The folder must be one your
   Windows user can write to (a folder on another drive works; `C:\Program Files` does not, because it needs administrator rights).
   Later updates install into the same folder without asking. It adds EVE-Cyno shortcuts to the desktop
   and the Start menu and starts EVE-Cyno at the end.

## Uninstall on Windows

Uninstall EVE-Cyno from Settings > Apps > Installed apps (or the Start menu). The uninstaller asks one question:
**"Also delete my EVE-Cyno data (characters, settings, plugins)"**, unchecked by default.

- **Unchecked:** your characters, settings and plugins stay, so installing EVE-Cyno again brings them back.
- **Checked:** it also deletes the sign-ins and AI keys EVE-Cyno keeps in Windows Credential Manager and its folders under
  `%APPDATA%\eve-cyno-desktop`. If a sign-in cannot be removed, it says that some may still be in Windows Credential Manager:
  delete them there yourself (Control Panel > Credential Manager > Windows Credentials, the entries named
  `eve-cyno-desktop:character:…`). In that case the ESI cache, settings and plugins still go, but the folder
  `%APPDATA%\eve-cyno-desktop\cynod` stays, with `characters.json` (the list of your characters, the only record of which sign-ins
  may be left). Once those entries are gone from Credential Manager, delete that folder yourself.
- An update never shows this question and never deletes data.

## Install on Linux (AppImage)

1. Download `EVE-Cyno.AppImage` into a folder you own, for example `~/Applications`, and, for a first install, check it (below).
2. Make it executable and start it:

   ```
   chmod +x ~/Applications/EVE-Cyno.AppImage
   ~/Applications/EVE-Cyno.AppImage
   ```

3. The first start adds EVE-Cyno to your app menu, with its icons (`~/.local/share/applications` and
   `~/.local/share/icons/hicolor`).

- Keep the AppImage in a folder you can write to: updates replace it in place. In a read-only place EVE-Cyno cannot update itself
  and shows a notice for each new version instead. You may rename it; a renamed AppImage updates under its own name.
- On a FAT or exFAT drive an update needs free space for a third copy of the AppImage for a moment. Without it the update is not
  installed and the next start records in its log file that the install failed (`UPDATER error install_failed`); the AppImage you
  have keeps working.
- To remove EVE-Cyno: first remove your characters in the app, which deletes their sign-ins (refresh tokens) from the desktop
  keychain. Then `~/Applications/EVE-Cyno.AppImage --remove-desktop-integration` removes the menu entry and the icons it added (only
  those), and you delete the AppImage. Your data stays until you delete its folders (below). If you no longer have the app, delete
  the sign-ins with `secret-tool clear service eve-cyno-desktop` (from libsecret; it deletes every keychain entry whose `service`
  attribute is `eve-cyno-desktop`, which is how EVE-Cyno stores them) or in your keychain's own tool (KWallet Manager, Seahorse).

## Check a download

EVE-Cyno checks every update it installs, but nothing checks the file you download for your first install. You can, with
[minisign](https://jedisct1.github.io/minisign/) and the release public key:

1. Download `latest.json` and `latest.json.minisig` from `https://downloads.eve-cyno.dev/desktop/stable/`. `latest.json` names the
   newest version, each file's URL, its size and its SHA-256.
2. Check the signature:

   ```
   minisign -Vm latest.json -P RWSQ7UgZl6v1rzgpc/VWHvZwixyZAEMnBjfdgzi7k0tbQUhNWrrU+ezX
   ```

   It must print `Signature and comment signature verified` and `Trusted comment: eve-cyno-desktop release stable <version>`, with
   the version you downloaded. If it says the signature's key id is another one, run it again with the standby key below.
3. Compare the downloaded file's SHA-256 with the one in `latest.json` (`files` > `linux-x64` or `win32-x64` > `sha256`):
   - Linux: `sha256sum EVE-Cyno.AppImage`
   - Windows (PowerShell): `(Get-FileHash .\EVE-Cyno-<version>-setup.exe -Algorithm SHA256).Hash.ToLower()`

The release public keys (EVE-Cyno trusts these two, and either may sign a release):

- `RWSQ7UgZl6v1rzgpc/VWHvZwixyZAEMnBjfdgzi7k0tbQUhNWrrU+ezX` (key id `AFF5AB971948ED90`, the one in use)
- `RWTT/lGpiK7XhnHrI01aKfySyxCzjy54z0yZ+NmPhMxUGi8FfC8LmdIB` (key id `86D7AE88A951FED3`, the standby)

## Updates

Automatic updates are on by default.

- 60 seconds after EVE-Cyno starts, and every 6 hours after that, it asks `https://downloads.eve-cyno.dev/desktop/stable/latest.json`
  and its signature. A newer version is downloaded in the background, checked against the signed size and SHA-256, and announced
  with "EVE-Cyno <version> is ready. It installs when you quit EVE-Cyno."
- **When you quit**, the update installs. On Linux the AppImage is replaced in place (the next start is the new version). On
  Windows the installer runs silently for your user (no administrator prompt) and EVE-Cyno does not restart by itself: start it
  again. Nothing installs while Windows logs off or shuts down; it waits for the next quit.
- EVE-Cyno never installs a version that is not newer than the one it runs, an older version than the newest it has seen, or a
  file the signed manifest does not name. A mirror or cache can delay an update, but it can never make EVE-Cyno install an old or
  foreign file.
- The checks send only `User-Agent: EVE-Cyno/<version>`: no account, id or cookie. They ignore system proxy settings (such as
  `HTTPS_PROXY`); on a network that only allows a proxy they fail, and you can turn them off.
- A copy that cannot update itself (a read-only AppImage, Linux outside an AppImage, a portable Windows copy) shows one notice per
  new version: "EVE-Cyno <version> is out. Download it from Discord".
- With **Update automatically** off, a new version shows one notice instead: "EVE-Cyno <version> is out. Download it in Settings >
  Updates."

### The Updates page

Settings, Updates (the palette's "Settings, Updates" row opens it) shows the version you run and what the app updater is doing:
"Up to date, checked 12 minutes ago", "Checking for updates", "Downloading 0.9.1: 34 of 118 MB", "EVE-Cyno 0.9.1 is out" with its
release notes (What's new, shown as plain text) and, with Update automatically off, **Download now**, or "EVE-Cyno 0.9.1 is ready.
It installs when you quit EVE-Cyno" with **Restart now**. Download now checks once more and downloads that version the same way
the automatic update does (the same signature, size and SHA-256 checks); then it installs when you quit, or at once with Restart
now. A copy that cannot update itself shows the Discord download instead. Under "Plugins" it lists the plugin updates (see
"Plugin updates and Keep" below) and says how the plugin list stands ("Signed index verified, 2 minutes ago", "Plugin list not reachable", "Plugin list not verified"). **Check now**
asks again at once. A problem reads in words, for example "The update could not be verified. Nothing was installed; EVE-Cyno tries
again later." Release notes and plugin names are shown as text, never as markup.

### Turning updates off

Settings, Updates has the switches (the palette's "Settings, Updates" row opens it):

- **Check for updates** off stops the checks entirely: the app's and the plugin list's. No new plugin list arrives, so no new plugin update
  and no new revocation can arrive either. What EVE-Cyno already holds keeps working: revocations in the last verified list keep applying
  (see "Revocation"), and Install and Update keep working from that list until it expires or a check since failed the trust chain (then
  they stay off, also after a restart, until a list verifies again). Marketplace screenshots stop too: they load only when you ask (the
  **Load screenshots** button on a plugin's page; the permission lasts until you quit the app or change this switch). A screenshot
  EVE-Cyno already holds in its cache still shows.
- **Update automatically** off keeps the checks and shows "EVE-Cyno <version> is out" with a link to the release notes (What's
  new) and **Download now**, but never downloads or installs an update until you press Download now. **Restart now** installs a
  downloaded update at once. Switching Update automatically from on to off stops a download in progress and removes a downloaded
  update that has not been installed yet. While it is already off, a file you got with Download now stays until it is installed;
  to drop it, switch Update automatically on and off again.
- **Update plugins automatically** is the same for plugins: an update that asks for new permissions, changes who made the plugin
  or replaces a copy you installed by hand always waits for you to review it.

Both switches replace the earlier instruction to edit a file by hand. They are stored in `updates.json` in the profile folder (on
Linux `~/.config/eve-cyno-desktop/electron/updates.json`, on Windows `%APPDATA%\eve-cyno-desktop\electron\updates.json`) as `"auto"` and
`"check"`; the page writes them, and you never need to edit the file. Both default to `true`. EVE-Cyno reads a file it cannot parse as empty: updates stay on, and its next state write replaces
the file.

### The way back from a bad update

1. Turn off Update automatically (Settings, Updates), so the bad version is not downloaded again.
2. Download the previous version from `https://downloads.eve-cyno.dev/desktop/<version>/` (the file names are at the top of this
   guide) and install it.
3. On Linux you can also put the previous AppImage back, with EVE-Cyno closed: the update keeps it as `.EVE-Cyno.AppImage.previous`
   next to the AppImage until the new version has run for a minute.

   ```
   mv ~/Applications/.EVE-Cyno.AppImage.previous ~/Applications/EVE-Cyno.AppImage
   ```
4. Once a fixed version is out, switch Update automatically back on.

## The marketplace

The marketplace shows only while EVE-Cyno holds a verified plugin list. The list is published; until EVE-Cyno has reached and verified it
(for example on a first start without a connection), there is no Marketplace button, no rail item, no "Add plugin" tile and no Marketplace row in the palette.

### Browsing and installing

- **Browse.** The Marketplace button in the top bar (or the rail item, the "Add plugin" tile, or the palette) opens the list: cards with
  the plugin's name, author, version, short permission tags ("all characters", "2 scopes", "1 host") and "signed". Search looks at
  name, author and summary; the chips filter by category. A plugin's page shows what it does, what changed in this version, the
  permissions in plain words, a link to its source (it opens in your browser) and Install. There are no ratings and no install counts;
  feedback goes to Discord. A theme package shows "Theme package" and is added to Settings, Appearance, with no permission prompt.
- **Screenshots.** A plugin's page shows its screenshots under the description; the cards in the list show none. Click one to open a
  larger view with its caption and "2 of 5"; Left and Right move between them and Escape closes it. A picture that fails to load, or
  fails its check against the signed list, shows a placeholder, and Install works the same. Only the newest version's pictures show.
  A listing from a private source shows none. With **Check for updates** off, a page shows the pictures already in the cache and a
  **Load screenshots** button for the rest.
- **Install.** The app downloads the file, checks its size and SHA-256 against the signed list, unpacks it in a staging folder and shows
  the permission prompt for what it unpacked. **Allow** moves it into place and starts it; **Deny** (or any failure) removes the
  staging folder and keeps nothing, not even a refusal. Nothing runs before you allow it.
- **Where installing fails.** A marketplace install fails if EVE-Cyno's data folder is on a FAT or exFAT drive. On Windows it can also
  fail for a plugin with very deep folders, when a file's full path gets longer than Windows allows (MAX_PATH). Nothing is left half
  installed.
- **Check now.** The button in the list's top bar asks for the plugin list at once, the same check as the 4-hour one. Afterwards the bar says
  "Checked just now. Nothing new." or "Checked just now. 2 updates found." (the updates are listed on the Updates page and on their plugins).
  It is off for 30 seconds after a check that worked, so pressing again does nothing and sends nothing. With **Check for updates** off it is off
  too, and its hover text says where to turn it on.
- **"Asks only for what is listed here."** The page's permission lines come from the signed list. The install prompt is the final word:
  it lists everything the plugin asks for, and can show a line the page does not (a plugin that wants to run in the background, for
  example). Read the prompt.
- **"Run compiled code (WebAssembly)"** is a line of the install and update prompts (and of the plugin's permission list), not a switch:
  the plugin may run WebAssembly, a compiled program, inside its own sandbox, with no access beyond its other permissions. If the plugin
  can also send data out, the line says it could run code it did not ship with. For a plugin that does not come from the official list
  it adds where it comes from and that EVE-Cyno does not review it. Install only what you trust, as for any plugin.
- **Install is off** with a reason when the list cannot be trusted right now: "the plugin list could not be verified" (a download that
  failed its signature or size; the last good list stays), "the marketplace is not reachable", "the plugin list is out of date" (it
  expired by your computer's clock: set the clock right, or wait for a newer list) or "the plugin list is older than one seen
  before". The cached list stays visible. Update buttons go off with the same reason ("Updating is off: ..."), and so does Retry on
  a failed install. After a list failed verification, Install and Update stay off across a restart until a list verifies again.

### Signed and not signed

"signed" in the prompt, the card and the plugin page means: the file is exactly the one EVE-Cyno's signed plugin list names (same
size, same SHA-256, same id, version, author, name and permissions). It says nothing about what the plugin's code does beyond its
permissions. A plugin you copied into the plugins folder yourself, or a copy that no longer matches what the marketplace installed,
is **not signed**: its prompt reads "unverified · not signed" and has a "Not signed" row. The word "signed" never appears next to it
without "not".

**A plugin that is refused at every start.** If the folder of a marketplace plugin (for example the Mining Ledger) no longer matches what the
marketplace installed (it was moved, copied back from a backup, or replaced), EVE-Cyno treats it as a copy you made yourself and refuses it at
each start, because its author name is reserved. You see no row for it in Settings, Plugins, and the Marketplace card still offers Install. Clicking
Install shows the box "Checking the archive" with a full progress bar that never ends, because the folder is still there. To recover: close
EVE-Cyno, delete the plugin's folder (on Linux `~/.config/eve-cyno-desktop/electron/plugins/installed/dev.evecyno.miningledger`, on Windows
`%APPDATA%\eve-cyno-desktop\electron\plugins\installed\dev.evecyno.miningledger`), start EVE-Cyno and install the plugin again from the
Marketplace. Deleting the folder does not touch your settings or the plugin's stored data.

**The Mining Ledger moved to the Marketplace.** The Mining Ledger no longer ships with EVE-Cyno; it installs from the Marketplace like any other
plugin. After you update the app it is gone from Home and from Settings, Plugins until you install it. Its stored data and settings are kept and
come back when you install it. The install prompt asks for its permissions again (four rows). If you had revoked its Network permission, the
prompt announces the reset of its stored data; if you allow it, its stored data except its settings is cleared (Deny keeps everything).
Until EVE-Cyno can reach and verify the plugin list, the Marketplace does not show or its Install is off; nothing is lost meanwhile.
Uninstalling the plugin removes its data.

A plugin whose name is, or reads like, EVE-Cyno, Settings, Characters, Marketplace or Home, or contains "evecyno" once look-alike
letters are folded (a Cyrillic "е" for "e"), is refused, so no plugin can pass for the app's own prompt. An author name that contains
"evecyno" is refused too, unless the plugin comes with the app or is first-party. A real name that happens to contain it (for example
"Steve Cynon") is refused as well; that is the price of the rule.

### Plugin updates and Keep

- **Update plugins automatically** (Settings, Updates; on by default). A plain update (no new permission, the same author and name)
  is downloaded and checked at once, then applied while the plugin is not running: when it stops, or at the next start before any
  plugin starts. EVE-Cyno posts "<name> updated to <version>" and "No new permissions." With the switch off, the update waits for
  your **Update** on the Home tile, the Plugins row, the Marketplace page or the Updates page.
- **An update that waits for you** never opens a prompt by itself. It shows "Update 1.2.0" with a tag that says why: **needs review**
  (it asks for new permissions, the reset of the plugin's stored data, to run in the background, or to run compiled code (WebAssembly) while it can also send data out), **changed** (another author or
  name, or it replaces a copy you installed by hand) or **looks alike** (the new author or name is not the old text but reads the same,
  for example a different letter that looks the same). Looks alike beats changed, and changed beats needs review. A prerelease
  version is cut at its first hyphen in the tag; the full version is the tag's title and the Updates page shows all of it.
- **Review** opens the permission prompt for the new version, with only what is new marked. For a change of identity the prompt names
  the new author and where it comes from; for a look-alike it spells out the characters that differ by code point ("U+0069 becomes
  U+0456"), ASCII letters included, so a different letter that prints the same reads differently.
  **Allow update** installs it. **Keep <version>** keeps the old version running with its old permissions: the staged copy is dropped,
  no refusal is recorded, and the update is not offered again until a newer version is listed. **Update anyway** (on a kept
  update) asks again.
- **There is no Keep for a revoked version.** If the version you run was revoked, it cannot run, so the prompt offers **Don't allow**
  (the plugin stays off until you allow) and **Allow update**.
- **Update now** appears on a staged update (downloaded, waiting for the plugin to stop): it stops a running plugin and starts the
  new version at once.
- A new version that the app refuses to load after the swap rolls back to the old one; the update is not fetched again until a newer
  version is listed, and Update retries it.

### Revocation

The marketplace can revoke a plugin by its id, for named versions or all of them, with a reason. A revoked plugin is disabled at once,
before it can start (the cached list is read before any plugin starts), with one notice per version. Its tile reads "Revoked" and
offers Remove (and "Update to <version>" when a fixed version is listed); **Enable is refused** while the revocation holds. Installing
or updating to a version that is not revoked lifts it. Nothing is deleted: the plugin's data stays until you remove it. A revoked theme
package that you added is removed from Settings, Appearance; themes that come with the app are not revocable. Revocation covers
plugins you installed by hand and the ones that come with the app too. It keeps applying when the list has expired and when "Check for
updates" is off (the last list is kept); a list that is older than one already seen never undoes a revocation.

### Private sources

A private source is a plugin list that a group runs for itself, next to the EVE-Cyno Marketplace. EVE-Cyno does not review it. Add one
only when the group that runs it gave you its address and its public key.

- **Add a source.** Settings, Plugins, "Plugin sources", Add source. Enter a name, the list's address (it ends in `/index.json` and
  starts with `https://`) and one or two public keys, then the app checks the source: it fetches the list once and verifies it with the
  key you gave. The result shows the key's id and fingerprint and the number of listings. Compare the id and fingerprint with what the
  group published. You can add at most 8 sources. A source cannot use an `eve-cyno.dev` address, a name the app uses itself, or one of
  EVE-Cyno's own keys, and its host must resolve to a public address.
- **The key.** The app trusts only the key you paste, from the moment you add the source. It never fetches a key from the source. If the
  group rotates its key, use Change key in the row's menu: the source and its plugins stay.
- **What a source sees.** Its operator sees your IP address, the app version (`EVE-Cyno/<version>`), when the app checks the source (at
  start and then every 4 hours while "Check for updates" is on, and when you press Check now, or Install, or an Update that has to download)
  and which plugin archives you download.
  No account, id or cookie is sent, and no cache tag (ETag) either: the app never sends back a tag the source gave it.
  A plugin archive is asked for only right after the app fetched and verified the source's list, never from a list it fetched before.
  A plugin's source page link opens in your browser at the address the list gives, so the source can tell that visit is yours.
  Anyone who knows a source's address can read its list: the group's own data server is what limits who can use the plugins' data.
- **What it can offer.** Plugins that go through the same permission prompt as any other plugin. The prompt shows "Source: <name>" and a
  "Not reviewed" line. A plugin from a source is never shown as first party, and its names follow the same rules as any other plugin's.
  Theme packages are taken only from the EVE-Cyno Marketplace. A source can revoke only the plugins you installed from it.
- **One plugin id, one source.** A plugin you installed from one source cannot be installed or updated from another; the other source's
  listing shows "Installed from <source>". Updates come only from the source the plugin was installed from.
- **Remove a source.** Remove source in the row's menu lists the installed plugins that will be turned off. They stay installed with
  their data, show "Source removed" and cannot run until you add the same source again (they come back as they were) or uninstall them.
  If the app cannot read its list of sources (a damaged file), the plugins show "Source not known" until you add the sources again.
  Adding a source again with a different key asks you to confirm before it restores the plugins.
- **A source that is offline or out of date** is not removed: its installed plugins keep running; only installs and updates from it are
  off until its list verifies again. An Install or Update you press that has to download checks the source first; when that check fails,
  or "Check for updates" is off, it says the download did not finish. An update downloaded before the source went offline (or before you
  turned "Check for updates" off) can still be applied: Update then asks nothing of the source.

### What the app asks `plugins.eve-cyno.dev`

Right after start and every 4 hours (a check whose list failed verification retries once after 10 minutes; any other failed check waits for the next 4 hours), only if "Check for updates" is on:

- `index.json` and `index.json.minisig` (a few hundred bytes, asked with the last ETag, so an unchanged list answers "not modified");
- the catalog `catalog/<sha256>.json` only when its hash changed, and a plugin archive only when you install or update;
- a screenshot, `shots/<sha256>.png` or `shots/<sha256>.webp`, only when you open a plugin's page, once per picture (later views come
  from the cache on your disk). With "Check for updates" off, only after you press **Load screenshots**.

The requests carry `User-Agent: EVE-Cyno/<version>` and nothing else: no account, id, cookie or query string, and they ignore system
proxy settings. The list is verified with keys built into the app; the files stay in `market/` in the profile folder and are verified
again at every start. The only other address that can be contacted on your behalf is the source link on a plugin's page, and only when
you click it. Screenshots come from the same address.

What the screenshots add: the index server can learn from your IP address and the time which plugin's page you opened, the first time
you open each of its pictures. Nothing else is sent: no account, character, cookie or query. With "Check for updates" off, this
happens only when you press Load screenshots. Every picture is checked against the signed list before it is drawn.

## Permissions at the first start

The plugins that ship with EVE-Cyno (Multi-client, Map, AI Chat, Fit manager, Assets) are inside the app. Each asks for its permissions once, and the app asks for all of them in **one window** called "Permissions", after the first-run wizard ends. The window is drawn by EVE-Cyno itself ("Drawn by EVE-Cyno" in its header), so a plugin cannot fake it. Nothing is allowed until you answer.

- **The rows.** Each plugin has one row: a tick, its name, a "Built in" tag and one line that names every kind of access it asks for. A plugin that ships with EVE-Cyno is ticked at the start. That line is the whole list, so a closed row counts as read and you do not have to scroll first. Buttons and ticks ignore clicks for half a second after the window appears, and the note at the bottom says so.
- **Details.** The Details arrow on a row opens the full list of that plugin: each line with its explanation, the exact ESI scopes and hosts, and its optional items with their switches (on at the start). If a plugin can read your characters, Details also offers "All characters" or "Choose characters…", and choosing opens the character list inside the same window.
- **Allow all.** One click allows every ticked plugin that ships with EVE-Cyno, with its optional switches as they stand. The button shows the count, "Allow all (5)". Allow all never covers a plugin from another author: if such a plugin is in the window, it sits under "From other authors", its list is open, its tick is off and the button reads "Allow all from EVE-Cyno (N)". You can tick that plugin only after the window's list has been scrolled to its end, and its Allow counts only with its own tick.
- **Accepting some, refusing others.** Untick a plugin, or switch off an optional item, and **Allow selected (N)** appears next to Allow all: it allows the ticked plugins and refuses the unticked ones. A plugin with "Choose characters…" and no character picked is refused. Required permissions have no switch in this window; only optional items do.
- **Refuse all** refuses every plugin in the window. An unticked plugin is marked "Will be refused", and the note at the bottom says how many will be.
- **After an app update** that makes several of these plugins ask for more, the same window opens as "Permission update": each row shows only the new lines (marked "New"), Details shows the rest, and the buttons read "Allow all updates (N)" and "Don't allow".
- **What stays a separate question.** A single plugin that asks alone, a question a plugin starts itself for an optional item, a plugin installed from the Marketplace, an update that changes who made a plugin or that clears its stored data, and the chat channel picker each open as their own dialog, as before. Only the plugins that ask together at start-up share the window.
- **Less to read for plugins that ship with EVE-Cyno.** These plugins no longer ask for access to files (through a file chooser you answer), fit data, their local database, the list of your EVE windows and notifications. The app grants those for them and does not draw the lines. The exception is a line that says what a plugin may see or save about names (today only Multi-client's files line): that line is still asked. Plugins from the Marketplace and other sources are never covered by this: they ask for everything they list.

### If you refused

A refused plugin does not run. Its tile on Home says "Needs permission." (and Settings, Plugins shows "Needs permission"). The app does not ask again for the same version. Press **Review** on the tile: the permission dialog for that plugin opens again, and Allow starts it. A new version of the plugin asks again by itself. An optional item you switched off stays off and the plugin runs without it; switch it back on under Settings, Privacy, or press the plugin's own button that asks for it. Settings, Privacy also lists what each plugin holds and lets you revoke it, as before.

## Playing with EVE-Cyno

- **Run EVE in "Fixed Window" mode** (EVE's borderless window), not "Fullscreen": EVE-Cyno's thumbnails, overlays and notices are
  windows drawn above the game.
- **Linux, EVE under Proton: clicking thumbnails.** While an EVE client has the focus, Wine keeps the mouse pointer grabbed, so
  clicks on a thumbnail go to the game. To click thumbnails while playing, turn the grab off once in the EVE prefix, with every EVE
  client and the launcher closed. In `~/.steam/steam/steamapps/compatdata/8500/pfx/user.reg` (back it up first), add:

  ```
  [Software\\Wine\\X11 Driver]
  "GrabFullscreen"="N"
  "GrabPointer"="N"
  ```

  Then start EVE again. Steam's Proton settings have no switch for this, and EVE-Cyno never edits the game's prefix itself.
  Hotkeys work without this step.
- **GNOME**:
  - Plain GNOME has no tray, so EVE-Cyno's tray icon does not show there. Closing the main window hides EVE-Cyno; starting
    EVE-Cyno again brings it back. Settings > Hotkeys and thumbnails says so under "Close to tray" ("No tray on this desktop");
    turn "Close to tray" off if closing the window should quit EVE-Cyno instead. A GNOME extension that adds a tray (AppIndicator
    support) shows the icon.
  - Hotkeys: GNOME does not pass keys to X11 key grabs while a Wayland app has the focus. In Settings > Hotkeys and thumbnails,
    set "Hotkey path" to "Portal", so GNOME's global shortcuts portal (GNOME 48 or newer) carries them; GNOME may ask you to
    confirm the shortcuts. The portal holds at most 32 hotkeys. A hotkey marked "On the portal, no trigger yet" fires once you
    give it a trigger in the desktop's shortcut settings ("Set trigger in system settings", where the desktop offers it).
    On the portal path, recording a plugin hotkey (Mining Overlay, Abyss Overlay) frees that plugin's shortcuts for the moment of
    recording, so the desktop may ask you to confirm them again afterwards.
  - That thumbnails and overlays stay above a fullscreen EVE window is not verified on GNOME yet (Proton reports "Fixed Window"
    mode as fullscreen too).

### Game events

A plugin that asks for "game events" (the `gameEvents` permission, from plugin API 1.2.0) is told what your game logs say happened:
damage, misses, repairs, warp scrambles and disruptions, jams, energy neutralizers and vampires, mining yields and stops, and jump
and undock markers. It gets these as typed events, never as the raw log text, and never chat. It does not need the Characters
permission and sees every character you play on this computer.

- **English clients only.** The wording of the logs is read in English. In another language the lines parse to nothing: a plugin
  sees no events (the plugin can tell, because it also gets the share of lines it understood for each character).
- **No setting in EVE.** EVE writes Gamelogs on its own. Only chat logs need "Log Chat to File", and game events never read chat.
- **Names.** A player shows in the logs as `Name[TICKER] - Ship - Module` or as `Name[TICKER](Ship)`. A plugin that cannot send
  data out of your computer (no network access, no services) gets the name as written. Every other plugin gets only "this is a
  player" and a small number that tells different players apart on the current page; it never learns who they are.
- **Neutralizers.** The log words are the same whether an energy neutralizer hits you or you hit someone; only the text colour in
  the raw log tells them apart. EVE-Cyno reads that colour.
- **What the logs do not contain.** Webs, target painters, sensor dampeners and tracking disruptors were not seen in any of the 258
  real Gamelogs, nor in test captures on 2026-10-29 (each was activated against another client and nothing was logged;
  failed jam attempts produced no line). So the status cannot be shown, and no plugin can show it.
- **Mining.** A real ice line was seen on 2026-10-29: `You mined 1 units of Blue Ice IV-Grade` with
  `Additional 1 units depleted from asteroid as residue`, the same shape as ore. A critical hit on ice has not been seen yet, so its
  shape is unverified (the ore critical, `Critical mining success! You mined an additional N units of <ore>`, is verified).
- **Compression.** Compressing in space writes `Successfully compressed Blue Ice into 9 Compressed Blue Ice.` (seen 2026-12-14,
  ice). From plugin API 1.35.0 a plugin gets it as a mining event that names the raw ore and the number of compressed units made.
- **Docking.** The logs write `Undocking from ...` and `Jumping from A to B`. A line for docking has not been seen; it is probably
  not written, so a "docked" marker may never arrive.

**Not yet confirmed against a real log.** These phrases are built from the wording other tools use or from the same shape as a
confirmed one. Nobody has seen them in a real EVE log yet, so they may not match, and anything that depends on one of them stays off
by default. Every other phrase EVE-Cyno reads has been seen in a real log.

- `RemoteRep.hull`: you repair the hull of another ship.
- `RemoteRep.in.hull`: another ship repairs your hull.
- `MissOut.plain`: your weapon misses a target ("Your <weapon> misses <target> completely").
- `MissOut.group`: your weapons miss a target, worded for a group of modules ("Your group of <module> misses <target> completely").
- `NeutIn.by`: an energy neutralizer hits you, worded with "by". The same hit worded without it is confirmed.
- `StopHoldFull.orehold`: a miner stops because the ore hold is full (the ship's cargo hold is confirmed).
- `StopDepleted.old`: a miner stops because the asteroid is gone, in the older wording (the current wording is confirmed).
- `StopTargetLost.deactivates`: a miner stops because its target is no longer there, in the "deactivates" wording.
- `Notice.Dock`: the line for docking at a station.

## Characters

The Characters page lists your characters in their groups, as rows or as cards; it can also open in its own window.

### Reordering characters

You choose the order of your characters within each group.

- **With the mouse.** Drag a character by the grip left of its row (on a card, the grip on its top edge). A line shows where it
  lands, and the page header says the place, for example "Drop to place Kara Voss at position 3 of 5 in Main. Esc puts it back."
- **With the keyboard.** Tab to a character's grip and press Space or Enter to lift it. Up and Down (in the cards view Left and
  Right too) move it one place, Home and End move it to the ends of its group. Space or Enter drops it; Esc, or Tab away, puts it
  back; the focus then goes to the next stop after the grip, as if nothing had moved. A screen reader's own Enter or Space (browse
  mode) on the grip lifts and drops it too.
- **One place at once.** Alt + Up or Down on a focused row or grip moves it one place; in the cards view Alt + Left or Right on a
  card's grip does. A held key moves it step by step, each after the page has stored the last. The line at the foot of the page
  says each step, for screen readers.
- A character moves within its own group. To move it to another group, use Settings > Characters. A group with one character has
  no grip.
- EVE-Cyno keeps the order between starts. The top bar, the Characters page and its own window, Settings > Characters, the command
  palette and the character picker of a plugin's permission prompt follow it. A new character joins the end of its group.
- Plugins get your characters in the order you added them, not in this order.

## Multi-client

The Multi-client plugin shows a live thumbnail for each of your EVE clients above the game, lets you cycle through clients with hotkeys and keeps the arrangement per profile. Open it from Plugins; its page is the settings.

- **Thumbnails.** One per client and one per login window. Click one to bring that client forward; Ctrl+click minimizes it; Ctrl+Shift+click brings back the last window you used that is not an EVE client (your browser, for example; nothing happens if there is none); Shift+click skips or includes the character when cycling, until the plugin restarts. Drag with the right mouse button to move (hold Shift to skip snapping once), turn the wheel to resize. Size, opacity, label, border colour and what hides the thumbnails are set per profile. The band behind the name has its own colour ("Label background") and an opacity from 0 to 100 %; at 0 % it is transparent. Snap, zoom on hover, zoom factor and hide delay are app settings and are read-only on the plugin page ("Change in Settings > Plugins > Multi-client").
- **Profiles.** Up to 16. New, Clone, Rename and Delete are at the top of the page; the last profile cannot be deleted. Switching a profile moves the thumbnails to that profile's places and sizes. "Separate layout for each active character" keeps one arrangement per character you switch to; turning it off asks first and deletes those arrangements. "Reset layout" puts the thumbnails back in their starting cascade.
- **Cycle groups and hotkeys.** A group has members in cycle order (drag the handle or use the arrow buttons), a Next hotkey and a Previous hotkey. Press Record, then the key combination; Esc cancels. A refused key (another plugin or program holds it, the system has no such key, the desktop has not assigned it yet) is shown right under the field. When the app is briefly too busy (many clients starting at once) the hotkeys are registered a little later by themselves; until then the field shows the waiting line. If that still has not worked after about a minute, the field reads "Not registered yet: the app was too busy. Edit any hotkey to try again." At most 64 hotkeys are active; the last ones are left out and marked.
- **Shift plus a letter.** The "Use Shift+X / Shift+Z" button on an empty group registers those two keys when you click it. A global hotkey is taken from every program, so capital X and Z can no longer be typed anywhere while it is registered. A combination with Control or Alt, or an F key, avoids that.
- **Linux.** Under Proton, clicking thumbnails needs the one-time `GrabPointer` change described in "Playing with EVE-Cyno". F13 to F24 often have no key on Linux and may be refused.
- **Export and Import.** Export saves all profiles, layouts, groups and hotkeys, with the character names, to a JSON file you pick (at most 1 MiB). Import adds the profiles of such a file to yours (never replaces them; at most 16 in all) and matches characters by name. A profile keeps at most 65 layouts (the shared one and 64 per-character ones); the result line counts what was kept and what was left out, on export and on import. A file that is not a layout file, is too large or is from a newer plugin version is refused and nothing changes. The plugin needs the "files" permission for this (given when you install or update it; without it the buttons are off and the page says to reinstall or update) and never learns a file's path.
- **Regions.** A region is an area of one display that thumbnails dock into. The Regions section creates, renames, edits the area of and deletes regions (up to 8; an area must lie fully on one display) and lists each region's members, which you add, remove and reorder with the drag handle or the up and down buttons. Drop a thumbnail with its centre inside a region and it docks and takes its tile; drop it outside and it leaves the region and keeps the spot; drop it inside its own region and it snaps back. The page tells you when the members do not fit or the region is over-full. Regions are drawn on the settings page only, never over the game.
- **Select several thumbnails.** Shift+right click toggles a thumbnail's selection (corner ticks mark it). Dragging or turning the wheel on a selected thumbnail moves or resizes every selected one together. "Clear selection" in the Layout card drops the selection. A locked profile has no selection.
- **Undo.** The "Undo" row in the Layout card undoes the last thumbnail edit (a move, a group move, a skip or a dock) and names it. Ctrl+Z on the plugin page does the same, except in a text field or while a hotkey is being recorded, and the Other hotkeys card has a bindable "Undo the last thumbnail edit" hotkey. Undo is one step, there is no redo, and it is forgotten when you switch profile, import, press Reset layout or close the thumbnail.
- **Other programs.** The Visibility switch "Show previews of other programs" (off by default) gives each window of the extra window classes you set in Settings (the plugin page lists them, read-only) a thumbnail labelled with its window class, never its title. Those thumbnails have no status chip, hotkey or character colour and share the 32 thumbnail slots after your characters and login windows.
  - **Which name to enter.** At most 8 entries of 1 to 64 characters from `A-Z a-z 0-9 . _ -`. On Windows an entry is the program's file name, with or without `.exe` (`notepad` and `notepad.exe` both match). On Linux it is the window class.
  - **Finding the name on Windows.** Start the program, open Task Manager > Details and read the Name column of the process that owns the window. Or run in PowerShell `Get-Process | Where-Object MainWindowHandle -ne 0 | Select-Object ProcessName,Id` (add `.exe` yourself; the list shows the names without it). The window's owner is not always the program you started: many apps draw their window in a helper process. Steam is one case: its window belongs to `steamwebhelper.exe`, not `steam.exe`, so enter `steamwebhelper`. If the name you entered shows no thumbnail, look for the helper.
  - **Finding the class on Linux.** Run `xprop WM_CLASS` in a terminal and click the window; the second quoted string is the class (an X11 or XWayland window; a window of a native Wayland program has no X11 class and cannot be listed).
  - Names never include a window title: EVE-Cyno does not read titles of other programs.
- **EVE window positions.** "Save positions" in the "EVE window positions" card stores where your running EVE client windows sit (per install, not in any profile or export). "Restore positions", or the bindable "Restore EVE window positions" hotkey, moves them back and says how many it restored and why it skipped the rest. It acts only when you click or press the hotkey, never by itself, and skips windows that are minimized, maximized or full screen. On Windows and on Linux under X11 it moves windows; on Wayland the game runs as an XWayland window and is moved too, but a Wayland-native window cannot be, and where the system cannot move windows Restore is off with a line saying so while Save still works. On Windows a borderless window that covers its whole monitor counts as full screen and is left where it is.
- **Fire hotkeys on key release.** The switch in the Other hotkeys card makes every hotkey fire once, when you let go of the key, instead of when you press it. Hotkeys that go through the desktop's shortcut portal still fire on press; the card counts them and marks each one "fires on press", and the switch is off when all of them use the portal.
- **Search.** Ctrl+K also finds the settings that plugins declare; the group "Plugin settings" lists their titles, and Enter opens that plugin's settings form.
- **Statuses.** With the Game events permission each thumbnail shows one status chip in its name band (Tackled, Under attack, Jammed, Mining stopped, Mining stalled, Being repaired, Mining or Quiet; the most urgent one, the rest in the Characters table, which also lists Log not readable: a thumbnail never shows that one), and the Statuses section has a "Show statuses" switch (off: no chips, frames or status notifications, Game events stays granted), sets which chips show, the Under attack threshold and the stall tolerance, how long each status stays shown (Hold times; Tackled 30 s by default), and which statuses send a desktop notification (Tackled and Mining stalled by default; none for the client in the foreground, none for a character you mute in the Characters table). The hotkey "Focus the most urgent client" brings forward the client with the most urgent alert. It reads English game logs only. Webs, target painters and dampeners are not shown because they are not seen in any real log (see "Game events"), and hull repair lines are unconfirmed, so the Being repaired number can read low. Mining stalled is a guess from the learned mining cycle plus a tolerance plus the extra wait you set in Statuses (default none; raise it to ride out unloading); a deliberate stop looks the same, so mute that character if it raises it. Details are in the plugin's README.
- **A profile from a newer plugin version, or one that cannot be read,** is left untouched and the page is read-only until the plugin is updated. You can still switch to another profile, or press New to start a fresh one. If the plugin cannot read its saved settings at all (a locked file, for example), the page says so and offers Retry; nothing is changed until a read works.

## Mining Overlay

The Mining Overlay plugin draws an always-on-top list of your mining characters above the game: one row per character with the state, the time since the last mining cycle against the cycle it learned, the m³ per hour and an estimate of the hold with the time until it is full. It is an EVE-Cyno plugin that installs from the Marketplace (the app does not ship it). Open it from Plugins; its page is the settings.

- **Install.** Install "Mining Overlay" from the Marketplace. The install prompt lists what it asks for: your characters, game events (mining and notices), the overlay window, and the optional ESI ship type, whose switch is on. Switch that row off if you do not want it; you can still allow it later with Allow on the plugin's page.
- **Hotkeys.** The Hotkeys section has two: show or hide the overlay, and Reset all but Hauler/Command. Both start empty. Press Record (or Change), then the key combination; Esc, a click elsewhere or leaving the window cancels, and Remove clears the chord. While you record, the page releases its hotkeys so the keys reach it; they are registered again when the recording ends. A chord the other hotkey already holds is refused ("Used by ...").
- **Fixed Window.** Run EVE in "Fixed Window" mode, not "Fullscreen": the overlay is a window drawn above the game, and on Windows EVE's exclusive Fullscreen hides it. On Linux it stacks above the game the way the Multi-client thumbnails do; that it stays above a fullscreen EVE window on GNOME is not verified (Proton reports "Fixed Window" as fullscreen too). The overlay sits on the primary display.
- **Display only.** Clicks go through the overlay to the game, it sends no input to the game, and it plays no sound and shows no desktop notification. The page sets whether it is shown, its corner and offset, its width (340 to 560 px), the density and the rate unit (m³ per hour or per minute).
- **Rows and names.** A row appears when a game log shows a mining cycle. The row says Mining, Learning, Stalled, Stopped, Hold full or No data. A character with no name known to EVE-Cyno is labelled "Client 1", "Client 2" and so on, by its place in the list. English game logs only, as for game events.
- **The hold is an estimate.** The game log gives units; the plugin turns them into m³ with each ore's volume from the game's static data and compares the sum with the base mining hold of the hull. Skills, rigs and modules are not applied, so every hold figure carries a tilde. Pick the hull of each character on the page, or turn on "Use ESI ship type" for it (below). With no hull the row shows "Hull not set" and no hold.
- **Hold rules.** The hold is full on the game's "cargo hold is full" line and empty when the ship undocks. A full hold stays full until the ship undocks, you press Reset hold, or the character mines again (the estimate then restarts from empty). Unloading in space leaves no line in the log: press Reset hold after you unload. When the plugin starts, it reads each character's newest game log, however old: an old session shows No data, and a full hold whose "cargo hold is full" line is 10 minutes old or more is not carried over.
- **Stalled is a guess.** A row turns Stalled when no cycle came for the learned cycle plus the stall tolerance (default 25 %), the extra wait (default 150 s, against 0 in Multi-client, so that retargeting and unloading do not flip a row between Stalled and Mining) and the log lag. A deliberate stop looks the same. Lower the extra wait to see a stall sooner.
- **Optional ESI ship type.** The plugin can read the ship a character flies so the hold follows the hull. The ESI permission "read ship type" is one for the whole plugin: the install prompt asks for it (its switch is on), and if you switched it off there, Allow on the page asks for it again. After that you turn it on per character in the table, and the character must be signed in to EVE-Cyno. You can decline and keep picking the hull. Only the ship type is used: the ship's name is never stored or shown.
- **Privacy and uninstall.** The plugin sends nothing out of your computer. It stores its settings and, per character, the hull pick, the ESI switch and the time of your last Reset hold, never a character name, a character id or what you mined. Uninstalling it from the Marketplace removes that data.

## Abyss Overlay

The Abyss Overlay plugin draws an always-on-top list of the NPCs in your current Abyssal room above the game: the NPC types and how many of each, a kill order, the damage they deal and their weak resists. Everything is read from your game log. It is an EVE-Cyno plugin that installs from the Marketplace (the app does not ship it). Open it from Plugins; its page is the settings.

- **Install.** Install "Abyss Overlay" from the Marketplace. The install prompt lists what it asks for: game events (combat, electronic warfare and notices), the overlay window and one hotkey. It asks for no network, no character list and no ESI.
- **Fixed Window.** Run EVE in "Fixed Window" mode, not "Fullscreen": the overlay is a window drawn above the game, and on Windows EVE's exclusive Fullscreen hides it. On Linux it stacks above the game the way the Multi-client thumbnails do; that it stays above a fullscreen EVE window on GNOME is not verified.
- **Display only.** Clicks go through the overlay to the game. It reads no screen, sends no input to the game, copies nothing from the overview (Ctrl+A on the overview selected nothing in the one run that was tried), and plays no sound and shows no notification.
- **How rooms are found.** The log has no line for entering a room. A new room starts when combat stops for the gap (default 15 s; the page sets 6 to 60 s) and the next NPC line comes from a type not seen in the previous room. You can also start a room yourself with the New room button or a hotkey you record on the page (Record, then the key combination; Esc cancels; Remove clears it; there is no default chord); that always wins. Two rooms with the same NPCs in a row, or a short pause between rooms, may be missed: press New room.
- **Recording the New room hotkey.** Press Record (or Change), then the key combination; Esc, a click elsewhere or leaving the window cancels, and Remove clears it. While you record, the page releases the hotkey so the keys reach it; it is registered again when the recording ends.
- **Counts are a lower bound.** The plugin counts the weapon lines of each NPC type in one second of the game log (the first volley of the room). An NPC that does not shoot in that second is not counted until it does. The shown count never goes down on one quiet second. It was checked against screenshots of two rooms of one run; treat it as "at least this many".
- **Tier and weather are your pick.** The log does not say which filament tier or weather you are in. Choose them on the page; the weak resists and the weather lines follow your choice. A wrong pick gives wrong resist advice.
- **Limits.** Built from one recorded run (three rooms, one English client, Windows); other tiers, weathers, clients and Proton are not checked. English game logs only. No survival panel, no timers, no loot or spawn lists. One client's room is shown at a time.
- **Wording.** Weather and family texts are adapted from the EVE University Wiki under CC BY-SA 4.0, with the page named in the plugin. They were checked against the live wiki on 2026-11-29; the wiki changes, so a number can drift.
- **Privacy and uninstall.** NPC names are kept only when they match the bundled table of Abyssal NPCs; any other name (players, structures) is dropped at once and never kept, shown or logged. The plugin sends nothing out of your computer and stores only its settings (tier, weather, gap, chord, window position). Rooms live in memory and are gone when the page reloads. Uninstalling it from the Marketplace removes the settings.

## Map

The Map plugin shows New Eden on a dark canvas from a copy of the EVE static data that ships with the app. It works offline from the first start. It asks to see all your characters, to read EVE data through ESI (where your characters are) and to act in your EVE client through ESI (autopilot waypoints from *Send to EVE*); these are the lines of its entry in the Permissions window, and Details names the exact scopes. It does not use the network, and it keeps running in the background, which the app grants it without asking because it ships with the app (you can switch that off under Settings, Privacy, Background, and the app then parks the map after it has been hidden for a while, so other plugins' markers are forgotten and they send them again). The list of your EVE windows is granted for it without a line, as for the other plugins that ship with EVE-Cyno. Open it from Plugins.

- **Three views.** *New Eden* draws every system that is connected by gates. *Regions* is a list or a graph of the regions and their gates (switch List | Graph; the choice is remembered); pick a region to open it fitted to the pane, with the gates that leave the region drawn as short stubs. *Distance* shows the systems within 1 to 10 gate jumps of a centre system (5 by default) with the jump count next to each name. A click on a system in New Eden opens its region.
- **Moving around.** Drag to pan, turn the wheel to zoom around the cursor. Hover a system for a card with its name, security status and region; click to keep the card open.
- **Names.** System names show when systems are far enough apart on screen (about 60 px between neighbours). In the first view of New Eden at 900 x 600 only about 9 of the 65 region labels fit; zoom in to read more.
- **Search.** Type a system name in the search box; Enter centres the canvas on it.
- **Routes.** The route panel takes a start and an end, *fastest* or *safest* (safest keeps to high security when it can), and a list of systems to avoid. The route is listed as jumps with security and drawn as the layer "Your route". If no gate path exists you see "No route".
- **Send to EVE.** Under a found route, *Send to EVE* sets the route as autopilot waypoints for the characters you tick (the arrow opens the list; your character groups tick their members; up to 20 characters). By default only the destination is sent and the game picks its own path; *Every jump as a waypoint* sends each system of the route (at most 50). The characters' old waypoints are replaced. One press covers all ticked characters, and each gets its own result line. A character that signed in before this feature has to be re-authorised once in Settings, Characters. *Use route of* in the panel's header brings back the route the map last sent to a character. Nothing is sent without a press.
- **Search as you type.** The search box and the From, To and Avoid boxes of the route panel open a list of up to 8 matching systems with security and region. Arrow keys move, Enter or a click picks, Esc closes. *Clear route* under the route result removes the route from the map.
- **Where it opens.** On the last region you looked at; on the first run on New Eden. The Characters box can follow one of your characters (it asks for the character list, the location scope and the window list; allow them in Settings, Privacy) and marks that character's system on the map. Stars in New Eden are drawn small and grow as you zoom in.
- **Jump bridges.** In Settings, Plugins, Map, the *Jump bridge network* box takes one bridge per line, for example `C-N4OD --> J5A-IX` (`->`, `=>` and `<->` also work; a structure id in front of the line is ignored). Every bridge is drawn on the map as a dashed arc in the jump bridge colour, whenever the view shows both of its ends (a bridge between two regions shows in New Eden and in a view that holds both). Both directions count once; blank lines and lines starting with `#` are ignored. The route panel's *Use jump bridges* switch (on by default) lets routes use them: a bridge counts as one jump, shows a `JB` badge on the row it enters ("14 jumps · 2 by bridge") and is drawn on the network's arc as a thicker dashed line in the route colour. The panel shows how many bridges are loaded and how many lines were skipped (hover it, or press it to list the first lines with their reason). A line longer than 200 characters is skipped. Plugins that use the map service can learn your bridge network when they ask for routes with bridges, so allow the map service only for plugins you trust. The *Use jump bridges* switch only changes your own routes: it does not hide the network from plugins. A plugin that draws a route through the map service also learns whether a hop is one of your bridges, because a hop that is neither a gate nor a bridge is refused.
- **Layers.** Other plugins can put markers on the map: an orange ring and a count on a system, and on the card the age of the report (`0:24`), a kind icon, text and tags. The Layers list shows one row per layer (a plugin can have up to 8) with show, hide and clear, and a filter by kind and tag. A layer you hide stays hidden when the plugin sends it again and after you restart the app. Markers are kept in memory only and expire (after an hour unless the plugin says otherwise, and never after more than 24 hours), so a restart starts with an empty map. A map you leave hidden keeps its markers: after 30 minutes hidden it only frees the memory it needs for drawing, keeps the markers (they still expire on time) and draws them again when you open it.
- **Region links and Characters.** In a region, *Links* lists the gates to other regions and opens them (*Back* returns). *Characters* follows a character or whichever EVE window is active; panning by hand pauses it and *Recenter* resumes. The map shows your location on screen only; it is never sent to other plugins.
- **Where are my characters.** On the Map's Regions tab each region card shows up to three small portraits of the characters that are in it, and *+N* for more. Click a portrait to follow that character; *+N* opens the Characters box. Offline characters are greyed with a dashed edge, at the last place they were seen. Characters that need a new sign-in are not shown. On the map itself the same portraits stand at each character's system (the followed one with a ring); hover one for the name and the place, click it to follow.
- **What it does not do.** No 3D view. No jump-range routes yet, and no heat maps by constellation or region (area layers are drawn per system). Pochven and the Jove regions are not drawn, and wormhole space is not in the data. It never reads your game or chat. Where your characters are is read on your computer, shown only on your own screen, and never passed to another plugin. The data is the bundled copy only; there is no update check.

Plugin authors: the service contract is in `plugins/map/README.md`.

## Intel

The Intel plugin reads your intel channels, puts what they report on the map and warns you when hostiles come close.

**Intel moved to the Marketplace.** Intel no longer ships with EVE-Cyno; it installs from the Marketplace like any other plugin. After you update the app it is gone from Home and from Settings, Plugins until you install it, and its alarms stop until then. The install prompt asks for its permissions again, and you pick your intel channels and the characters it follows again. Uninstalling it from the Marketplace removes its stored data.

- **Channels.** Press *Pick channels* on the Intel page and choose your intel channels. Intel reads those and no other channel. Turn on *Log Chat to File* in the game's settings, or there is nothing to read: the game writes a channel's file only while a client with that setting sits in it. The status band says *Not listening* when no client of yours joined a picked channel since the last downtime, or the setting is off, and how long ago the last line came when a channel is just quiet. Lines are read in English only.
- **Paste and clipboard.** You can also paste a line into the box at the bottom of the page and press Read, or turn on clipboard watching in Settings, Privacy and copy lines in the game. Paste never raises an alarm.
- **Alarm.** A report from a channel raises an alarm when it opens a system or its count grows, and when a character of yours jumps or logs in so that an open report is now in range or closer than before. Up to 2 jumps from an online character or a home system is a toast with a sound; up to 5 jumps is a toast, silent unless you pick a quiet alarm sound. Each system alarms once in 5 minutes, unless it moves from the quiet range to the loud one. Distance counts stargates only, not your jump bridges. A line whose system is uncertain, a follow-up, a `clr` and a question never alarm. Click a toast to see that system in the feed. If several come at once the app holds some back, and the next one says how many.
- **Settings.** In Settings, Plugins, Intel: how long a report stays open, both alarm ranges, the loud and the quiet alarm sound and their volume, and your home systems, one per line. The ranges have no upper limit. Every sound can go on either alarm. Play beside a sound tries it at the volume in the form, before you save, so you can try it over the game. A name that is no system shows in the status band.
- **Feed.** One row per line that names a system: how long ago, how many, the system, the ships, tags such as `nv` or `gate`, and where the line came from. A click opens the line as it was written. Chatter and questions are not listed.
- **Map.** A report puts a ring and a count on the system, and one mark per enemy when you are zoomed in far enough: a symbol of its class when the ship is known, a dot when it is not. A system holds up to 8 symbols and 24 marks; the count says the rest. `clr` closes a system: its marker leaves the map at once, and the line stays in the feed. A report expires after 15 minutes.
- **Kills, route, waypoint.** Open a row and press *Kills* for the kills of the last hour in that system, with zKillboard as the source; a kill's zKillboard link opens it in your browser. The system's name goes to `data.eve-cyno.dev`, and nothing else does. Press *Route* to draw a route on the map from your nearest online character, with your jump bridges. Press *Waypoint* with a character's name to set one autopilot waypoint in that client. A click sets one waypoint. Nothing here runs without a click. A character that signed in before this feature has to be re-authorised once for waypoints: the page tells you, and the fix is in Settings, Characters.
- **Gate camps, route danger, roam targets.** Three tabs beside the feed read public files about gate kills from the data service. Each has a *Show on map* switch, and Intel remembers your choice. *Gate camps* is on from the first start: the Map rings the systems with a fight, a likely camp or a gank pattern, so Intel downloads the public gate file about once a minute while the switch is on, and sends nothing about you with it. Kills with no camp pattern are listed on the tab only. Switch it off on the *Gate camps* tab; the Map's *Layers* list then says *Gate camps (off in Intel)*. *Route danger* and *Roam targets* are off until you switch them on.
- **Uncertain lines.** If a word can mean more than one system, the row asks *Which system?* and shows the candidates. Nothing goes on the map until you click one. A plain name like `Keba` starts out uncertain too, and alone it is not read, because any word can be a system's name: give it a count, a ship or a keyword, as in `Keba +5`.
- **What it does not do.** It does not put pilot names on the map or in a toast, nor your location, apart from the start of a route you ask for. It does not store chat lines, does not open links in a line, and sends no chat line anywhere. It asks ESI where your online characters are, and the answers stay on your computer: in the page's memory and in the app's ESI cache, like any ESI answer. Local lists and raw d-scans are not recognised yet.

## Industry

**Where prices come from.** The order books of the five trade hubs (Jita, Amarr, Dodixie, Rens, Hek) come from one file on our server, `data.eve-cyno.dev`. The first estimates come from our server too. The file is rebuilt every 15 minutes, and Industry never reads prices from a file older than 30 minutes. Prices already in a plan stay until they are read again, and the page says when they are old. Everybody gets the same file, and the request names no hub, item or character. An item the file leaves out is read from the game's public API. So are other markets, and all order books when our server is away. The market of a player structure needs the sign-in of a character with access to it.

## Appearance: text size

Settings, Appearance has a "Text size" control with five steps: 90 %, 100 % (the default), 110 %, 125 % and 150 %. It makes the text and the controls of EVE-Cyno and of the main page of every plugin larger or smaller, in the main window, the pop-outs and the overview window. The choice is kept between runs. The first-run setup starts with this choice (step 1 of 5), so the rest of the setup already shows the size you picked; you can change it any time here.

- **Keys.** Ctrl+= makes the text one step larger, Ctrl+- one step smaller and Ctrl+0 goes back to 100 % (on macOS, Cmd instead of Ctrl). A held key steps once.
- **What keeps its size.** Overlays, live thumbnails and notifications stay at 100 %.
- **The window grows.** The smallest size of a window grows with the text (from 110 %), and a window that is now smaller than that grows with it. A maximised or minimised window grows when you restore it.
- **A small display.** A step whose smallest window does not fit the display is greyed out, and Ctrl+= stops at the largest step that fits. If you keep a large step and move the window to a smaller display, the window can shrink to the screen; it is not resized for you.

## Developer folder (plugin authors)

Settings, Plugins, Developer loads one plugin from a folder you pick (off by default). The folder reloads when its content changed since the last load, and not otherwise.

- **What counts as a change.** The host compares one stat line per entry (relative path, size, mtime, ctime, inode) with the last load. Only when a line differs does it hash the files (sha256). A read or a virus scan changes no line. A `touch` changes mtime and ctime, so the hash is computed, but the content hash matches the last load and nothing reloads. Events are debounced by 300 ms. The Reload button always reloads.
- **Bounds.** At most 4000 entries and 32 MiB. The `.git` folder is skipped and symlinks are not followed. Beyond a bound nothing can be compared, so the folder fails open: it reloads on events, at most one read every 2 s, growing to 30 s.
- **Limits.** A rewrite that keeps the size, mtime, ctime and inode is not seen: press Reload. A real change whose only events fall in the 300 ms right after a check may wait for the next event or for Reload.
- **A folder deleted and made again.** The same content gets a new watch and no reload. Changed content reloads. A missing folder unloads the plugin: the next check cannot read it, the reload fails, the plugin is removed and the log gets `DEV_PLUGIN_NOT_LOADED` with the reason code (not `DEV_PLUGIN_UNLOADED`, which is for turning the setting off or picking another folder).
- **Log codes:** `DEV_FOLDER_NOT_A_FOLDER` (the picked or saved path is not a folder; nothing is watched), `DEV_FOLDER_NOT_SAVED` (the plugin started but its allowed-folder record could not be saved), `DEV_PLUGIN_LOADED`, `DEV_PLUGIN_RELOADED`, `DEV_PLUGIN_NOT_LOADED`, `DEV_PLUGIN_NOT_STARTED`, `DEV_PLUGIN_UNLOADED`, `DEV_PLUGIN_UNLOAD_FAILED`, `DEV_PLUGIN_FRESH_DELETE_FAILED`. A line carries a code, never a path or an id.

## Where EVE-Cyno keeps its data

| What | Linux | Windows |
|---|---|---|
| Settings, the character order (`character-order.json`), installed plugins (`plugins/installed/`), added theme packages, `updates.json`, the verified plugin list and its state (`market/`) | `~/.config/eve-cyno-desktop/electron/` | `%APPDATA%\eve-cyno-desktop\electron\` |
| Log files (`eve-cyno.log`, plus `.1` and `.2`; up to 6 MiB, never uploaded) | `~/.config/eve-cyno-desktop/electron/logs/` | `%APPDATA%\eve-cyno-desktop\electron\logs\` |
| Character list and the ESI cache (`esi-cache/`, at most 256 MiB by default) | `~/.config/eve-cyno-desktop/cynod/` | `%APPDATA%\eve-cyno-desktop\cynod\` |
| Sign-ins | the desktop keychain (Secret Service, for example KWallet or GNOME Keyring), service `eve-cyno-desktop` | Windows Credential Manager, `eve-cyno-desktop:character:…` |

On Linux, `~/.config` is `$XDG_CONFIG_HOME` when that is set. The logs hold no character names, ids or tokens.

## Contact

Discord: https://discord.gg/XZzkH38dt9, or in-game `eve:Bythlak`.

## Disclaimer

EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.
