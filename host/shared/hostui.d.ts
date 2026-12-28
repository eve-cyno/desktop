// The host UI protocol: shared by the main process (tsconfig.json) and the host renderer pages (tsconfig.renderer.json).
// Declarations only. Later tasks add their methods to HostCalls and their events to HostEvents.

export type Rect = { x: number; y: number; width: number; height: number };

/** Which host window a page belongs to. */
export type WindowId = 'main' | `popout:${string}` | `view:${string}` | 'toast';

/** The window's state as the title bar and the layout need it. `request` is the ice title bar text (a plugin's permission request). */
export type WindowState = {
  maximized: boolean; pinned: boolean; focused: boolean;
  /** Content width in DIP. */
  width: number;
  /** Below 1200 narrow, 1200-1599 g3, 1600 and up g4. */
  mode: 'narrow' | 'g3' | 'g4';
  request?: string;
  /** The window carries the pin layer type (KWin): the window manager does not move it, so the title bar's drag is done by the host (window.drag). */
  hostDrag?: boolean;
};

/** A plugin's tile summary as the host keeps it (tile API v2). `asOf` is the ISO time the host applied it. */
export type TileSummary = {
  title?: string; lines: string[]; severity: 'normal' | 'attention' | 'alert'; badge?: string; asOf: string;
};

/** One plain-words permission line (badge list and prompt). `mono` holds the technical ids (scopes, hosts) shown in mono type. */
export type PermLine = {
  kind: 'characters' | 'esi' | 'network' | 'logs' | 'clipboard' | 'overlays' | 'hotkeys' | 'windowThumbnails' | 'windows' | 'notifications' | 'localNetwork' |
    'services' | 'storage' | 'database' | 'ai' | 'account' | 'files' | 'fit' | 'gameEvents' | 'background' | 'reset' | 'wasm';
  title: string; detail: string; mono: string[]; new?: boolean;
  /** An optional permission item: one line per item, `key` as optional.ts keeps it ('esi:<scope>', 'network:<origin>', 'clipboard:read', 'notifications', 'localNetwork'). The prompt gives it a switch. */
  optional?: { key: string };
  /** The switch of this optional item starts off (optional.ts STARTS_OFF); the answer names it in `turnedOn` to grant it. */
  startsOff?: true;
  /** An optional ESI item the host's registry marks per character (asked only of the characters the user turns it on for). */
  perCharacter?: true;
};

/**
 * One permission question as the host page draws it. `kind` is `runtime` when the plugin's view is shown when it asks, else `update`
 * when the plugin had a grant before (`previousVersion`), else `install`. `lines` are the new rows (marked `new` on an update; the
 * `reset` row first, the `wasm` row (API 1.30.0) after the required rows and before the optional ones, the `background` row last), `unchanged` the rows the plugin already had. `charactersAsked`: the request raises the
 * character access; `charactersLevel` says what the manifest asks for then (the picker narrows `all`; `selected` always needs it).
 */
export type PromptView = {
  id: string; pluginId: string; name: string; author?: string; version: string; colorClass: string;
  kind: 'install' | 'update' | 'runtime' | 'channels' | 'esiWrite'; lines: PermLine[]; unchanged: PermLine[]; previousVersion?: string; charactersAsked: boolean;
  /** Kind `esiWrite`: the host's confirmation of an ESI fitting write; `lines` and `unchanged` are empty and `charactersAsked` is false. */
  esiWrite?: EsiWriteView;
  charactersLevel?: 'selected' | 'all';
  /** Where the plugin came from (`market` is the "signed" marker) and the installed version a staged update keeps, when the request names them. */
  source?: 'bundled' | 'market' | 'manual'; keepVersion?: string;
  /**
   * The index the plugin is installed from or updates from, as the host named it: `official` (the Source row with `sourceName`, the
   * official index's name) or `private` (the Source row with `sourceName`, the name the user gave the source or a fixed text for one no longer listed, then the line
   * that EVE-Cyno did not review it). No `sourceKind`: no Source row (a manual copy, a bundled plugin, an ask the host named no index for); the page never names
   * the official index by itself.
   */
  sourceKind?: 'official' | 'private';
  sourceName?: string;
  /** A reviewed update that changes who the plugin is (the Updates row's `identity`): what the prompt shows besides the new author. */
  identity?: UpdateIdentity;
  /** Kind `channels`, the channel picker: the channels seen in the chat logs and the current picks. Only host pages read `seen`; the plugin never learns it. */
  channels?: { seen: string[]; picked: string[] };
  /** Where this prompt stands among the plugin prompts waiting now (a first run groups the bundled plugins into one permissions window; single prompts remain for the rest): set only when more than one is in the line. */
  place?: { n: number; of: number };
  /** Optional permissions, each present only when it applies: nothing required is new (a refusal is "Not now" and the plugin runs); the optional origins that alone fire the permission reset (`lines` has the reset row while one stays on). */
  optionalOnly?: true; resetWhen?: string[];
  /** The note under the rows, shown while at least one of `keys` (the marked optional rows) is switched on. */
  /** `required`: a required row asks a marked scope  (it is per character too), so the note shows whatever the switches; else it shows while one of `keys` is on. */
  /** `groups`: the note split per group of the marked scopes, in the rows' order; the page shows the texts of the groups that are on
   * (perCharacterNoteWords, host/shared/promptnote.ts). `text` is the whole note, every group's text once. */
  perCharacterNote?: { text: string; lead?: string; keys: string[]; required?: true; groups?: { text: string; keys: string[]; required?: true }[] };
  /** Who started an optional-permission ask made while the plugin is installed (permissions.request or a Privacy switch): the plugin, or the user. Absent on an install and an update. */
  by?: 'user' | 'plugin';
  /**
   * An update of a bundled plugin that asks only for kinds the old grant did not hold; a Deny keeps the plugin running and
   * leaves them revoked (grants.ts `denyRevokes`). The lead says so instead of "the plugin stays off until you do". Absent: a Deny turns the plugin off.
   */
  denyRuns?: true;
  /**
   * The pop-out that asks is under 480x400, so its page draws the short notice ("This window is too small to show the
   * request") with its "Show request" button instead of the prompt. That page cannot answer; the main window draws the prompt.
   */
  notice?: true;
};

/** The permissions window: the batchable asks of one start-up run, answered at once. `id` changes whenever a member leaves or is replaced. */
export type PromptBatch = { id: string; entries: PromptView[] };
/** One member's answer in `prompt.answerBatch`. */
export type BatchEntryAnswer = { id: string; decision: 'allow' | 'deny'; ticked?: true; selected?: number[]; declined?: string[]; turnedOn?: string[] };

/** The slot group of one line of an ESI fitting write, in the board's order. */
export type EsiWriteSlot = 'high' | 'mid' | 'low' | 'rig' | 'subsystem' | 'service' | 'drones' | 'fighters' | 'cargo' | 'other';

/**
 * What the host's confirmation of an ESI fitting write draws (PromptView kind `esiWrite`). Every string is the host's: its texts, the
 * vault's character name, the engine's item names, or plugin text the host cleaned (the plugin name, the fitting's name and description, the old fitting's
 * name: bidi, control and invisible marks removed, host/src/hostapi/esiwrite.ts esiWriteView). The page still sets each one with textContent.
 * `fitting.lines` holds one line per ESI item, grouped by slot in the board's order. `busy`: the user confirmed and the write runs.
 */
export type EsiWriteView = {
  action: 'save' | 'replace' | 'delete';
  characterName: string;
  fitting: { name: string; description: string; shipName: string; lines: { slot: EsiWriteSlot; quantity: number; name: string }[] };
  /** A replace's old fitting: its name and, when the engine knows the type, its ship; the texts' `thenDeletes` names both. */
  old?: { name: string; shipName?: string };
  texts: { title: string; lead: string; thenDeletes?: string; undo?: string; source: string; confirm: string; cancel: string; busy: string };
  busy?: true;
};

/** The picker's characters: the vault's, grouped by the user's groups (the ungrouped under "Characters"). `locked`: the vault cannot be read. */
export type PromptCharacters = { groups: { name: string; characters: { id: number; name: string }[] }[]; locked: boolean };

/** A plugin view's lifecycle as the host pages follow it. */
export type ViewState = 'starting' | 'ready' | 'crashed' | 'restarting' | 'stopped' | 'suspended';

/**
 * One plugin as the home grid, the rail and the full view show it. `permCount` is the number of permission lines of its current grant (storage excluded).
 * `revoked`: disabled by the marketplace or a private source (`revokedBy`); its tile summary, when it has one, carries no badge and
 * severity `normal` (the revoked tile board).
 */
export type HomeItem = {
  id: string; name: string; version: string; colorClass: string; icon: string;
  state: 'running' | 'starting' | 'suspended' | 'stopped' | 'crashed' | 'disabled' | 'needsConsent' | 'revoked';
  tile?: TileSummary; context?: string; quickAction?: string; popped: boolean; permCount: number;
  /** The user muted this plugin's notifications (no toast, listed as read). */
  muted: boolean;
  /** The plugin has the `notifications` grant (the tile menu offers the mute switch only then). */
  canNotify: boolean;
  /** A newer listed version is on offer (not one the user kept the old version over); `review`: it asks for new permissions (or the permission reset). */
  update?: { version: string; review: boolean };
  /** The private source the plugin is bound to (`off`: the tile reads "Source removed" or "Source not known"). */
  source?: PluginSourceView;
  /** `revoked` by a private source, its name ('' when it has none now); absent, the marketplace revoked it (or it is not revoked). */
  revokedBy?: string;
};

/** One notification as the panel and the toasts show it. `source` is 'host' for a notice of EVE-Cyno itself. `at` is an ISO time. */
export type NotificationItem = {
  id: string;
  source: 'host' | { pluginId: string; name: string; colorClass: string };
  title: string; body: string; severity: 'normal' | 'attention' | 'alert'; at: string; read: boolean;
  /** The "Test notification" of Settings > Notifications: it is not in the list, so its toast has no Open. */
  sample?: true;
};

/** One item of the top bar status area (`.st`): a host row or a plugin's status item. `tone` colours the dot. */
export type StatusRow = {
  id: string; text: string; tone: 'ok' | 'warn' | 'bad' | 'attention'; pluginId?: string; tooltip?: string;
  /** A host row: the short form narrow mode shows (instead of the page's own per-id word). */
  narrow?: string;
  /** A plugin row only: the plugin's palette class (its dot takes the plugin's colour). */
  colorClass?: string;
  /** A plugin row whose item has a command, or a host row with an action (`vault.reauth`): a click runs it (`status.run`). */
  clickable?: boolean;
};

/** One command palette result. `key` is opaque to the page (the host resolves it). `pluginName` is the plugin's display name (plugin rows and `Open <plugin>` rows). */
export type PaletteRow = {
  key: string; group: 'Characters' | 'Plugin commands' | 'Plugin settings' | 'Host'; title: string; hint?: string; pluginId?: string; pluginName?: string; colorClass?: string;
};

/** Which presence field a character does not share with EVE-Cyno (its scope is missing). */
export type Shared = 'online' | 'location' | 'ship' | 'wallet' | 'queue';

/**
 * A character's presence as the host formats it: strings only, `null` where nothing is known or shared. `asOf` is the newest value's time (epoch ms).
 * `loading`: no value and no answer yet; it ends at the character's first answer, or when a call gets no answer in time. `error`: no value and the
 * reads failed. `error` is the line that says why ("Could not read from ESI: <reason>. Retrying."), also while older values stay shown; null otherwise.
 */
export interface PresenceView {
  state: 'loading' | 'ok' | 'stale' | 'paused' | 'unavailable' | 'error';
  error: string | null;
  asOf: number | null;
  /** While `state` is `paused`: when the ESI pause ends (epoch ms); null otherwise or when unknown. */
  pausedUntil: number | null;
  online: boolean | null; onlineFor: string | null; lastSeen: string | null;
  location: string | null; security: 'high-sec' | 'low-sec' | 'null-sec' | 'wormhole' | null;
  ship: string | null; shipWhere: string | null; wallet: string | null;
  skill: { name: string; left: string; meter: number } | null;
  queue: { text: string; warn: boolean } | null;
  notShared: Shared[];
}

/** `missing` holds the labels of the scopes the character lacks. `needsReauth`: the Re-authorise action shows (a dead token, or scopes missing). `groupId` is `ungrouped` (the virtual group's id) for a character in no group. */
export interface CharacterRow {
  id: number; name: string; initials: string; groupId: string; scopeCount: number;
  missing: string[]; needsReauth: boolean; presence: PresenceView;
  /** The portrait as a `data:image/` URL; '': loading; null: it could not be fetched (the initials stay); absent: the host has no portrait source. */
  portrait?: string | null;
  /** One line per plugin with granted per-character scopes the bundle does not hold; absent when there is none. */
  optional?: OptionalScopesRow[];
}

/**
 * One line of a character row on Settings > Characters (the host's texts): `off` (Turn on shows), `partial` (the sign-in
 * holds some of the group's scopes the plugin holds, not all; Turn on shows), `asked` (a turn-on waits for its sign-in), `on` (the sign-in holds them).
 * `line`: "<Plugin>: <group> · <state>"; `title`: the scope labels of the group; `turnOn`: the Turn on button's accessible name; `head` and `only`:
 * the popup's head and its last line; `scopes`: what Turn on adds (off and partial: the scopes the sign-in lacks). `group`: the registry's group of the line ("corporation data",
 * "saving fittings"); a plugin holding both has two lines, and with `pluginId` it names one line (its page ids, the group its Turn on asks).
 */
export interface OptionalScopesRow {
  pluginId: string; group: string; state: 'off' | 'partial' | 'asked' | 'on'; line: string; title: string; turnOn: string; head: string; only: string;
  scopes: { id: string; label: string }[];
}

/** A group in the user's order; the characters in no group form the last, `virtual` one (id `ungrouped`, name `Characters`). */
export interface GroupRow {
  id: string; name: string; characterIds: number[]; virtual: boolean; chipsCollapsed: boolean; overviewCollapsed: boolean;
}

export interface VaultView {
  available: boolean;
  reason?: 'keychain_unavailable' | 'sso_unavailable' | 'probing' | 'vault_corrupt';
  bundle: 'standard' | 'allRead' | 'everything';
  /** The re-authorisation queue; `cause`: the plugin (its display name) whose grant queued characters. */
  queue: { pending: number; done: number; total: number; cause?: { plugin: string; added: number; characterIds: number[]; /** How many characters the switch to `switchTo` would queue (host-computed). */ switchCount: number; /** The bundle the fatigue screen offers: `everything` when the plugin's grant asks a write scope (all read-only would clear nothing), else `allRead`. */ switchTo: 'allRead' | 'everything' } };
}

/** Everything the chips, the overview and Settings > Characters draw. `focus`: the character whose row the overview scrolls to. */
export interface CharactersView {
  vault: VaultView; characters: CharacterRow[]; groups: GroupRow[]; mode: 'rows' | 'cards'; focus?: number;
  /** Set while the groups file cannot be used: why the list has none and none can be made, one sentence for the page. */
  groupsNote?: string;
}

/** The sign-in round the dialog shows. `expect`: the name of the character a re-authorisation expects. `scopes`: human labels. */
export interface RoundView {
  roundId: string; kind: 'add' | 'reauth'; deadline: number; expect?: string;
  progress?: { index: number; total: number }; scopes: string[];
  /** A re-authorisation: the name of the next pending character after this one (the dialog's "Next: <name>"). */
  next?: string;
  /** A re-authorisation that adds per-character scopes (a turn-on or a plugin's characters.open): the plugin's display name and the labels it adds (the Adds note). */
  adds?: { plugin: string; scopes: string[] };
  /** A re-authorisation of one known character: why it is asked (rounds.ts reauthReason), the dialog row's subtitle. */
  reason?: 'more access needed' | 'sign-in no longer valid';
}

/** How a round ended. `name`: the character that signed in (added or already there). `code`: the error code of `error`. */
export interface RoundOutcome {
  roundId: string; result: 'added' | 'already' | 'skipped' | 'timeout' | 'wrong_character' | 'denied' | 'error';
  code?: string; name?: string; detail: string;
}

/** A corner of the toast screen: top left, top right, bottom left, bottom right. */
export type Corner = 'tl' | 'tr' | 'bl' | 'br';

/** One monitor of the Notifications page. `n` counts left to right, then top to bottom; `where` is the place against the primary's centre; `bounds` are in DIP. */
export type MonitorView = {
  n: number; id: number; name: string; width: number; height: number;
  where: 'primary' | 'left' | 'right' | 'above' | 'below'; primary: boolean; bounds: Rect;
};

/** Where toasts show. `chosen`: the `n` of the monitor picked for `screen: 'monitor'` (null: none, or it is not connected). `missing`: that monitor's number (when it was chosen; null for an old file) and name while it is not connected. */
export type ToastPosView = {
  screen: 'game' | 'main' | 'monitor'; corner: Corner; monitors: MonitorView[]; chosen: number | null; missing: { n: number | null; name: string } | null;
};

/** The OS-facing settings of Settings > Hotkeys and thumbnails. `hotkeyPath: 'x11'` is what an old file may hold; the page cannot set it. `trayVisible`: null when the host cannot tell (not Linux, or the sidecar did not answer). `portalConfigure`: the desktop portal can show its own shortcut dialog. */
export type OsView = {
  closeToTray: boolean; startHidden: boolean; hotkeyPath: 'auto' | 'portal' | 'x11'; extraWindowClasses: string[];
  platform: 'linux' | 'win32' | 'darwin'; trayVisible: boolean | null; portalConfigure: boolean;
};
/** One plugin granted `overlays` and the thumbnail spots it saved. `label`: the pilot's name when the key is that pilot's host-issued key for this plugin, else the key. `x`, `y`, `width`, `height` are DIP. */
export type SavedLayoutView = {
  pluginId: string; name: string; colorClass: string;
  items: { key: string; label: string; width: number; height: number; x: number; y: number }[];
};
/** How one hotkey stands. */
export type HotkeyState = 'working' | 'taken' | 'other_app' | 'no_key' | 'invalid' | 'portal_unassigned' | 'portal_limit' | 'portal_failed';
/** One row of the plugin hotkeys list; the first row is the host's own (`pluginId: null`). `takenBy`: the plugin that holds the chord; `missingKey`: the key this keyboard lacks. */
export type HotkeyRow = {
  pluginId: string | null; plugin: string; colorClass: string | null; id: string; label: string;
  keys: string[]; state: HotkeyState; takenBy?: string; missingKey?: string;
};
/** `direct`: chords grabbed directly; `portal`: chords on the desktop portal, of at most `portalMax`. */
export type HotkeysView = { rows: HotkeyRow[]; direct: number; portal: number; portalMax: number };

/**
 * The parts of a permission grant the user can take back one at a time; Clipboard has its switch instead. `services` (the consumed services): a
 * declared kind of every plugin that consumes a service, so `privacy.revoke` and `privacy.allow` accept it (the grant code strips and restores it like any kind).
 * Settings > Privacy draws its row while the grant holds a service with a provider (the provider names, Revoke) and while it is revoked (by that Revoke, or by a Deny
 * in a bundled plugin's update; Allow); a service granted with no provider holds nothing and has no row.
 */
export type RevokeKind = 'characters' | 'esi' | 'network' | 'ai' | 'gamelogs' | 'chatlogs' | 'gameEvents' | 'background' | 'services';

/**
 * One row of Settings > Privacy. `values` are the chips (character names, "All <n>", scope labels, hosts, the providers' names of a Services row); `state` is the grant's: granted,
 * not granted (declared but absent, e.g. a denied escalation) or revoked by the user. `revocable`: the row offers Revoke. `resets`: revoking it
 * clears the plugin's stored data (Characters only). `watch` belongs to the Clipboard row of a plugin granted it: the switch and its indicator.
 */
export type PrivacyRow = {
  kind: RevokeKind | 'clipboard' | 'notifications' | 'localNetwork'; label: string; values: string[];
  state: 'granted' | 'not_granted' | 'revoked' | 'declined'; revocable: boolean; resets: boolean; watch?: 'off' | 'on' | 'paused';
  /**
   * Optional permissions: the row of one optional item (`key` as optional.ts keeps it), after the row of its kind; `values` holds that item. The kind's own row
   * lists its required items only. `declined`: the user switched it off (or refused it); never revocable: its switch is the control (`privacy.setOptional`). A granted optional
   * clipboard item is followed by a plain `clipboard` row that carries the watch.
   */
  optional?: { key: string };
  /** Scopes and game log rows while Characters is revoked: the grant has them but the plugin cannot use them. Not revocable then. */
  needsCharacters?: true;
};
/** A plugin's Privacy section: only the rows its manifest declares. `canEdit`: something declared is not granted (the "Edit permissions" link). */
export type PrivacyPlugin = {
  id: string; name: string; colorClass: string; rows: PrivacyRow[]; canEdit: boolean;
  /** A plugin that has a database (API 1.12.0, granted): what the files take (main.sqlite and its log, rounded to whole MB) of the quota. `near`: 90 % or more. Read from the file sizes, so a plugin that is not running costs nothing. */
  database?: { usedMB: number; quotaMB: number; near: boolean };
};

/**
 * One row of Settings > Plugins, in home order. `on`: the user's switch (the Disabled tag is the plugin switched off or its consent denied); `tag`: the status
 * column; `removable`: an installed plugin (the trash and the menu's Uninstall); `hasSettings`: it contributes a settings schema.
 */
export type PluginRow = {
  id: string; name: string; version: string; colorClass: string; icon: string; on: boolean; muted: boolean; canNotify: boolean;
  tag: 'disabled' | 'needsConsent' | 'crashed' | null; removable: boolean; popped: boolean; hasSettings: boolean;
  /** An uninstall that has not finished: the plugin is no longer registered, the row stays with the run's last state (its trash and Uninstall reopen the dialog, Retry is `plugins.uninstall`). */
  uninstall?: UninstallState;
  /** A newer listed version is on offer (as HomeItem.update). */
  update?: { version: string; review: boolean };
  /** The marketplace revoked the registered version (disabled; enabling is refused). */
  revoked?: boolean;
  /** Loaded from the folder of Settings > Plugins > Developer (the "From folder" tag); never removable. */
  fromFolder?: true;
  /** Where the plugin came from: a private source (`{id, name}`, or `off`); on a Plugins row also the official index, a file copy or the Developer folder (the ids `official`, `file`, `folder`); absent for a bundled plugin. */
  source?: PluginSourceView;
};
/**
 * A plugin bound to a private source. `{id, name}` while the source is in the list. `off`: the plugin is turned off because its
 * source is not (`removed`: the user removed it, `unknown`: nothing says why, a damaged store); `address` is the host and path of the install
 * record's `sourceUrl` (never the full URL). Both off states offer Uninstall and "Add the source again".
 */
export type PluginSourceView = { id: string; name: string } | { off: 'removed' | 'unknown'; address: string };
/**
 * Settings > Plugins > Developer: "Load a plugin from a folder" (`on`, off by default), the folder chosen (null: none), the plugin
 * loaded from it (null: none) and why it is not loaded: its id is registered already (`id_taken`), it does not pass the checks of an
 * installed plugin (`not_loadable`), or the chosen path is not a folder (`not_a_folder`).
 */
export type DevFolderView = {
  on: boolean; folder: string | null; plugin: { id: string; name: string; version: string } | null;
  problem: 'id_taken' | 'not_loadable' | 'not_a_folder' | null;
};
/** One field of a plugin's settings form, drawn from the plugin's own schema. `value` is the stored value, else the default. */
export type FormField = {
  key: string; widget: 'text' | 'number' | 'toggle' | 'radios' | 'select'; label: string; help?: string;
  defaultText?: string; default?: unknown; value: unknown; unit?: string; min?: number; max?: number; integer?: boolean;
  minLength?: number; maxLength?: number; pattern?: string; required: boolean; options?: { value: string; label: string }[];
  /** A text widget drawn as a multi-line box (`x-multiline` in the schema); its cap is 65536 characters, not 4096. */
  multiline?: boolean;
  /** A select with a Play button (`x-preview` in the schema): the plugin hears the form as it stands, and nothing is saved. */
  preview?: boolean;
};
/** What `plugin.settingsForm` answers: the form, no settings at all, or a schema the form cannot draw (`reason` names the keyword). */
export type FormView = { pluginId: string; name: string; version: string; colorClass: string } &
  ({ kind: 'form'; fields: FormField[] } | { kind: 'none' } | { kind: 'undrawable'; reason: string });
/** The progress of an uninstall: four steps, each named by `label`; `error` is the whole line the failed dialog shows. */
export type UninstallState = { id: string; phase: 'running' | 'failed' | 'done'; step: 1 | 2 | 3 | 4; label: string; error?: string };

/** The marketplace categories, as the catalog names them. */
export type MarketCategory = 'intel' | 'industry' | 'fleet' | 'fitting' | 'logistics' | 'tools' | 'themes';
export type IndexError = 'offline' | 'unavailable' | 'verify_failed' | 'rollback' | 'bad_index' | 'too_large' | 'disk' | 'unconfigured';
/** The verified index the host holds, as the pages see it: times only (the catalog hash and size stay in the main process). */
export type IndexHeld = { generated: string; expires: string; verifiedAt: number };
export type IndexState =
  | { phase: 'idle' | 'checking'; held: IndexHeld | null }
  | { phase: 'ok'; held: IndexHeld; checkedAt: number }
  | { phase: 'stale'; held: IndexHeld; checkedAt: number | null }
  | { phase: 'error'; reason: IndexError; held: IndexHeld | null; checkedAt: number | null };
/**
 * One listing as the Marketplace page draws it. `installed` is the installed version (a plugin: the registered one; a theme package: the added
 * package's, never a bundled one); `update` the newer listed one when an update is on offer; `revoked` the installed version is revoked;
 * `themes` the theme count of an added theme package (absent otherwise: the catalog carries no count). No archive URL or hash.
 */
export type MarketCard = {
  id: string; type: 'plugin' | 'theme'; name: string; author: string; firstParty: boolean; summary: string; categories: MarketCategory[];
  version: string; permSummary: string; builtIn: boolean; installed: string | null; update: string | null; revoked: boolean;
  /** The card's short permission tags (permtext.ts permTags: "all characters", "2 scopes", "1 host"); empty for a theme package. */
  permTags: string[];
  themes?: number;
  /** The private source the listing comes from; both absent for the official index. `sourceName` is the name the user gave it. */
  sourceId?: string; sourceName?: string;
  /** `id_taken`: the id is installed from another index, so this listing cannot install or update it. `by`: that source's name, "EVE-Cyno Marketplace", or null for a source that was removed or is not known. */
  /** `origin`: whose copy holds the id: the app (`bundled`), the user (`manual`), the official index, or a private source (`by` null when it was removed or is not known). */
  idTaken?: { by: string | null; origin: 'bundled' | 'manual' | 'official' | 'source' };
};
export type MarketPage = MarketCard & {
  description: string; source: string | null; released: string; changes: string; lines: PermLine[]; revokedReason?: string; revokedDate?: string;
  /** The newest version's screenshots of an official listing (never a URL, hash or size: `market.shot` fetches by index); always `[]` for a private source's listing. */
  shots: MarketShotInfo[];
  /** Update checks are off: an uncached shot is not fetched until `market.shotsAllow` (the Load screenshots button). */
  shotsOff: boolean;
};
export type MarketShotInfo = { caption: string; width: number; height: number };
/** `market.shot`: `ok` with a `data:image/png|webp;base64,` URL, `off` (not cached, no fetch allowed) or `failed` (a network, disk or check problem is a value, not an error). */
export type MarketShotReply = { state: 'ok'; url: string } | { state: 'off' } | { state: 'failed' };
/**
 * The host's install gate (market/client.ts installGate): `open`, or why installing and updating are off: `none` (no verified list),
 * `stale` (the held list expired), `verify_failed` / `rollback` / `bad_index` / `too_large` (a check since the last verified list failed the
 * trust chain; kept across a restart until a list verifies again).
 */
export type MarketGate = 'open' | 'none' | 'stale' | 'verify_failed' | 'rollback' | 'bad_index' | 'too_large';
/** `gate` is what the host's install and update calls decide by; `checksOn` the "Check for updates" switch (off, the list is not refreshed). */
export type MarketView = {
  visible: boolean; state: IndexState; gate: MarketGate; checksOn: boolean; categories: MarketCategory[]; cards: MarketCard[];
  /** Each private source's own state and gate (its banner; Install is off on its cards while the gate is not `open`). */
  sources?: SourceStateView[];
};
/** One private source's index state as the Marketplace and Updates pages draw it. */
export type SourceStateView = { id: string; name: string; state: IndexState; gate: MarketGate };
/** A key as the dialogs show it for comparison outside the app: `keyId` the 16 upper-case hex characters minisign prints, `fingerprint` the SHA-256 of the 32 key bytes in lower-case hex (64 characters). */
export type SourceKeyView = { keyId: string; fingerprint: string };
/** One row of the Plugin sources slab. `address` is the host and path (what the row shows); `indexUrl` the full address (its `title`). */
export type SourceRowView = { id: string; name: string; address: string; indexUrl: string; keys: SourceKeyView[]; state: IndexState; gate: MarketGate };
/**
 * The slab: the official row, the private rows, and the numbers the copy is built from (`limit` the most private sources, `everyHours` the automatic
 * check interval). `setAside`: this start found sources.json damaged and set it aside; `busy`: it is held by another process (nothing is known yet);
 * `checksOn` the "Check for updates" switch (off: no source is checked).
 */
export type SourcesView = {
  official: { name: string; address: string; state: IndexState; gate: MarketGate }; sources: SourceRowView[]; limit: number; everyHours: number;
  setAside: boolean; busy: boolean; checksOn: boolean;
};
/** What the Add dialog sends: untrusted text, checked by the host (1 or 2 minisign public key lines, primary first). */
export type SourceDraft = { name: string; indexUrl: string; keys: string[] };
/** `check` params: a draft (Add), `{id, keys}` (Change key's check against a list fetched now), or `{id}` (Check now of one source). */
export type SourceCheckParams = SourceDraft | { id: string; keys: string[] } | { id: string };
export type SourceRefusalView = { field: 'name' | 'indexUrl' | 'keys' | 'sources'; code: string; text: string };
/** Why a trial or an add failed other than by a rule of the store: `text` is the finished line. */
export type SourceFailure = { ok: false; refusals: SourceRefusalView[] } | { ok: false; reason: 'unreachable' | 'not_verified' | 'private_network' | 'checks_off'; text: string };
/**
 * The trial's result: the list was fetched and its signature verified with the keys given (nothing is saved). `keys` in the order given; `listings` how many
 * plugins the list carries (theme packages are not counted: a private source cannot carry them); `reviewed` is always false (the "Not reviewed" line).
 * `restore` (Add only): plugins of a source the user removed, at this address, under a key this list does not share: the dialog offers "Restore its plugins"
 * and shows the old key ids with their fingerprints; `add` takes `restore: true` to bind them.
 */
export type SourceCheckOk = { ok: true; keys: SourceKeyView[]; listings: number; reviewed: false; restore?: { plugins: { id: string; name: string }[]; keys: SourceKeyView[] } };
export type SourceCheckResult = SourceCheckOk | SourceFailure;
/** `add`: the source is kept and its client made; `restored` the plugins bound to it again (their ids), `rotated` those left off for want of a confirmation (their key ids come with `check`), `failed` the code of a rebinding not done. */
export type SourceAddResult = SourceFailure | { ok: true; source: SourceRowView; restored: string[]; rotated: string[]; failed?: string };
/** `edit` (Change key): the new key is kept; `failed` the code of an install-record rewrite not done yet (SourcePlugins tries it again on its own). */
export type SourceEditResult = SourceFailure | { ok: true; source: SourceRowView; failed?: string };
/** `remove`: `off` the plugins turned off with it (id and name; null while the install records are held). */
export type SourceRemoveResult = { ok: true; name: string; off: { id: string; name: string }[] | null };
/** Why an install failed ( market/installer.ts InstallError). */
export type MarketInstallError = 'busy' | 'not_found' | 'not_allowed' | 'built_in' | 'revoked' | 'offline' | 'unavailable' | 'too_large'
  | 'hash_mismatch' | 'archive' | 'listing_mismatch' | 'incompatible_api' | 'reserved_name' | 'theme_full' | 'disk';
/** Why the app refused an archive ( market/zipread.ts ZipRefusal), with `failed archive`. */
export type MarketZipRefusal = 'not_zip' | 'truncated' | 'zip64' | 'encrypted' | 'method' | 'too_many' | 'too_large' | 'ratio' | 'crc'
  | 'overlap' | 'mismatch' | 'bad_name' | 'link' | 'not_regular' | 'duplicate';
/** An install's state (market/installer.ts InstallState): no path, URL or hash. */
export type MarketInstallState = { id: string } & (
  | { phase: 'downloading'; received: number; total: number } | { phase: 'checking' } | { phase: 'prompt' } | { phase: 'installing' }
  | { phase: 'installed'; version: string } | { phase: 'denied' } | { phase: 'failed'; error: MarketInstallError; detail?: MarketZipRefusal });
/**
 * One plugin (or theme package) update as the Updates page draws it ( market/updates.ts PluginUpdateRow). `review`: it asks for new
 * permissions, a permission reset or to run in the background, or it changes who the plugin is (the user reviews it: no prompt opens by itself);
 * `identity` then says what changed (`manual`: the installed copy is not the marketplace's; another author or name), and `newPermissions` that
 * it asks for more than the plugin's grant (both can be set). `skipped`: the user kept
 * the old version over this one (Update anyway). `phase`: `staged` waits for the plugin to stop or the next start (only while both update
 * switches are on); `progress` while downloading; `error` after a failure (Retry); `refused` for a version the app refused to load once
 * it was swapped in (not fetched by itself again until a newer one).
 */
export type PluginUpdateRow = {
  id: string; type: 'plugin' | 'theme'; name: string; colorClass: string; from: string; to: string; review: boolean; skipped: boolean;
  phase: 'available' | 'downloading' | 'staged' | 'applying' | 'failed'; error?: MarketUpdateError; progress?: { received: number; total: number };
  identity?: UpdateIdentity; newPermissions?: true;
  /** The private source the plugin updates from; absent for the official index. */
  sourceId?: string; sourceName?: string;
};
/** Why a plugin update failed: an install's reasons, or `refused` (the app refused to load the new version once it was swapped in). */
export type MarketUpdateError = MarketInstallError | 'refused';
/**
 * An update that changes who the plugin is (market/updates.ts): `manual`, the installed copy is not the marketplace's; `author`, `name`: the
 * text before and after. `lookalike`: the two are not the same text but fold to the same comparison form (names.ts foldName: a rename that
 * reads, or prints, like the old one).
 */
export type UpdateIdentity = {
  manual: boolean; author?: { from: string | null; to: string | null; lookalike?: true }; name?: { from: string; to: string; lookalike?: true };
};
/** The plugins block of the Updates page: the index state, "Update plugins automatically", the rows and how many listed ones are up to date. */
export type PluginUpdatesView = { index: IndexState; auto: boolean; rows: PluginUpdateRow[]; upToDate: number; /** One index line per private source. */ sources?: SourceStateView[] };
/** What `market.update` answers: the row as it stands (not applied: kept, failed, or skipped without `force`), or the version now installed. */
export type MarketUpdateResult = PluginUpdateRow | { id: string; phase: 'updated'; version: string };

/** Page-to-host calls: `method -> {params, result}`. Later tasks add their methods here. */
// ---- Settings > AI. No key and no vault value is ever in a reply or an event: a provider carries only `hasKey`. ----
export type AiProviderKind = 'anthropic' | 'openai-compatible' | 'ollama' | 'claude-cli';
/** `hand`: the user added this model by hand (the host stores the flag; a fetched model has it false, and a fetch keeps the ones with it true). */
export type AiModelView = { id: string; tools: boolean; maxContext: number | null; hand: boolean };
export type AiProviderView = {
  id: string; kind: AiProviderKind; name: string; baseUrl: string; models: AiModelView[]; defaultModel: string | null; trusted: boolean; hasKey: boolean;
  /** The address is this computer or the local network (the "I trust this host" box matters only when it is not). */
  local: boolean;
};
/** What the form sends. `keyed` is not sent: the host sets it from `key` (a string or the saved key keeps it true). */
export type AiProviderInput = { id?: string; kind: AiProviderKind; name: string; baseUrl: string; models: AiModelView[]; defaultModel: string | null; trusted: boolean };
export type AiSaveResult = { ok: true; id: string } | { ok: false; reason: 'bad_url' | 'needs_trust' | 'bad_params' | 'keychain_unavailable' | 'key_required' | 'bad_key' };
/** "Turns per ask": how many model replies one ask of the AI Chat plugin may take, on every provider; a gesture grant pays for this many Claude Code turns. A whole number from 1 to 30; 12 by default. */
export type AskTurns = number;
/**
 * 'default', 'all' or a provider id; a cap in tokens per local month (a positive whole number) or null for none. The turns per ask are not here (see PluginAiRow.askTurns).
 */
export type AiPolicy = { providers: string; capTokens: number | null };
/**
 * What `ai.plugin.set` changes: at least one field; an absent one keeps the saved value. Send only what the player changed: the drawn row can be older than
 * another save. `askTurns` only for a plugin that provides `evecyno.aichat` (its row has `askTurns`).
 */
export type AiPolicyPatch = { providers?: string; capTokens?: number | null; askTurns?: AskTurns };
export type AiPrice = { inUsdPerMTok: number; outUsdPerMTok: number };
/** One local week or month of a plugin's use. `costUsd` sums the priced requests only (null: none was priced); `unpriced` requests had no price, so with `unpriced > 0` the cost is partial. `estimated`: some token counts are estimates. */
export type AiUsageRow = { requests: number; inputTokens: number; outputTokens: number; costUsd: number | null; estimated: boolean; unpriced: number; cli: boolean };
/** `allowed`: the plugin's AI grant is on. `revoked`: AI is off for it (revoked, or declared and not granted); the switch calls privacy.revoke / privacy.allow with kind 'ai'. */
export type PluginAiRow = {
  pluginId: string; name: string; colorClass: string; state: 'allowed' | 'revoked'; policy: AiPolicy; week: AiUsageRow; month: AiUsageRow;
  /** Whole percent of the cap used this month, 0 to 100; null without a cap. */
  pct: number | null; stopped: boolean;
  /** The saved "Turns per ask" (12 when none is saved). Present only on the row of a plugin that provides `evecyno.aichat`: only that row shows the control. */
  askTurns?: AskTurns;
  /** True for a plugin that does not come with the app: Claude Code is not offered for it, and a saved choice of it does not run. */
  claudeCodeUnavailable?: true;
};
export type AiSettingsView = {
  providers: AiProviderView[]; defaultProvider: string | null; plugins: PluginAiRow[];
  /** `entries` are the bundled list prices (`<kind>:<model id prefix>`), `overrides` the user's own with the same keys; `overridden`: there are some. */
  prices: { asOf: string; entries: Record<string, AiPrice>; overrides: Record<string, AiPrice>; overridden: boolean };
  /** The EVE data key is saved (the key itself is never sent). */
  dataKeySet: boolean;
  /** The local date the monthly caps reset, YYYY-MM-DD. */
  resetsOn: string;
  /**
   * The user's own Claude Code as a provider. `available`: this build has it (the section is shown only then). `enabled`: the user gave consent and the provider
   * (kind 'claude-cli', id 'claude-cli', no key, `baseUrl` the path or '') is in `providers`. `consentAt`: an ISO time, null while off.
   */
  claudeCli: { available: boolean; enabled: boolean; consentAt: string | null };
};
/** Why Test connection ended as it did: `ok`, or the board's line. `text` is that line; the Settings page adds the link (Replace key, Edit address, Test again). */
export type AiTestReason = 'ok' | 'key_rejected' | 'rate_limited' | 'server_error' | 'rejected' | 'unreachable' | 'not_local' | 'locked' | 'not_a_provider' | 'no_key' | 'unreadable' | 'insecure'
  | 'cli_missing' | 'cli_signed_out' | 'cli_bare' | 'cli_shim';
export type AiTestResult = { ok: boolean; text: string; reason: AiTestReason; models?: number };

export interface HostCalls {
  'window.control': { params: { action: 'minimize' | 'maximize' | 'close' | 'pin' | 'back' }; result: void };
  'window.state': { params: Record<string, never>; result: WindowState };
  /** Host-driven move of a window of the pin layer: `start` when the pointer goes down on the title bar's drag area, `end` when it goes up, `cancel` on Escape (the window goes back). */
  'window.drag': { params: { phase: 'start' | 'end' | 'cancel'; /** `start` only: the pointer's screen position (`MouseEvent.screenX/Y`, DIP) when it went down. */ x?: number; y?: number }; result: void };
  /** The page reports the padding box of `.pv` (viewport coordinates) for the plugin it shows; `null` hides the current one. */
  'view.slot': { params: { pluginId: string | null; rect: { left: number; top: number; right: number; bottom: number } | null }; result: void };
  'home.list': { params: Record<string, never>; result: HomeItem[] };
  /** The new home order: the ids of registered plugins, first to last. */
  'home.reorder': { params: { ids: string[] }; result: void };
  /** Opens (names shown) or closes the plugin rail and stores the choice; the answer is the choice now in effect (a failed write is retried on the next save or on quit). Main window only. The page reads the start state from `data-rail="open"` on its `<html>`. */
  'home.rail': { params: { open: boolean }; result: { open: boolean } };
  /** Shows the plugin in the main window (a popped-out plugin's own window is focused instead). */
  'plugin.open': { params: { id: string }; result: void };
  /** A window shows the loading panel for a suspended or stopped plugin that is not crashed: the host starts it (as `plugin.open` does). A failed start shows the crash panel. */
  'plugin.wake': { params: { id: string }; result: void };
  /** Moves the plugin's view into its own frameless window (focuses it when it is open already). */
  'plugin.popout': { params: { id: string }; result: void };
  /** Runs the tile's quick action command. */
  'plugin.quick': { params: { id: string }; result: void };
  'plugin.restart': { params: { id: string }; result: void };
  'plugin.enable': { params: { id: string; on: boolean }; result: void };
  'plugin.reload': { params: { id: string }; result: void };
  /** Asks the permission question of a plugin that needs consent again. */
  'plugin.review': { params: { id: string }; result: void };
  'plugin.permissions': { params: { id: string }; result: PermLine[] };
  /** The Marketplace: main window only. `market.view` the cards (catalog order is by name); `market.entry` one listing's page; `market.check` an index check now (no gesture needed; `manual: true`, the "Check now" button, sends nothing within 30 s of a check that ended well). */
  'market.view': { params: Record<string, never>; result: MarketView };
  'market.entry': { params: { id: string; sourceId?: string }; result: MarketPage };
  'market.check': { params: { manual?: boolean }; result: IndexState };
  /** One screenshot of an official listing's newest version (`index` 0..4): main window only. `bad_params` for a bad id or index; `not_found` for an unknown id, a private source's listing or no such shot. */
  'market.shot': { params: { id: string; index: number }; result: MarketShotReply };
  /** "Load screenshots": allows fetches for the official listing `id` until the update-check switch changes or the app quits; a user gesture and the main window only. `bad_params` for a bad id; `not_found` for an unknown id, a private source's listing or any `sourceId` (as `market.shot`). */
  'market.shotsAllow': { params: { id: string }; result: { ok: true } };
  /**
   * Installs the listing `id`: a user gesture and the main window only. Answers the install's final state; the steps come as
   * `market.install.state`. The archive, its hash and size are read from the catalog in the main process, never from the page.
   */
  'market.install': { params: { id: string; sourceId?: string }; result: MarketInstallState };
  /** Opens the listing's source page in the browser: a user gesture and the main window only; only the catalog entry's `https:` URL (the page supplies none). */
  'market.openSource': { params: { id: string; sourceId?: string }; result: void };
  /** "Report on Discord" on a Marketplace page: opens the project's fixed Discord invite (names no plugin); a user gesture and the main window only. */
  'market.report': { params: Record<string, never>; result: void };
  /** The plugin updates: main window only. */
  'market.updates': { params: Record<string, never>; result: PluginUpdatesView };
  /**
   * Updates `id` now (a user gesture, the main window): a plain update is applied (the plugin restarted when it ran); one that needs review
   * opens the prompt with "Keep <installed version>". `force`: "Update anyway" on a version the user kept the old one over.
   */
  'market.update': { params: { id: string; force?: boolean }; result: MarketUpdateResult };
  /** "Update plugins automatically" (on by default). */
  'market.setAutoPlugins': { params: { on: boolean }; result: PluginUpdatesView };
  /**
   * Plugin sources (market/sources.ts), main window only; every refusal's line is the host's finished text (SOURCE_REFUSAL_COPY), never built by the page.
   * `list` the slab (the official row, each private row, the limit); `check` a trial of an address and keys without saving anything (the Add dialog's "Check the source",
   * or, with an `id` and `keys`, Change key's check; with an `id` alone, "Check now" of that source); `add`, `edit` (Change key) and `remove` need a user gesture.
   * `bad_params` for a malformed argument, `not_found` for an id that is no source, `unavailable` while sources.json is held by another process or cannot be written.
   */
  'market.sources.list': { params: Record<string, never>; result: SourcesView };
  'market.sources.check': { params: SourceCheckParams; result: SourceCheckResult | SourceStateView };
  'market.sources.add': { params: SourceDraft & { restore?: boolean }; result: SourceAddResult };
  'market.sources.edit': { params: { id: string; keys: string[] }; result: SourceEditResult };
  'market.sources.remove': { params: { id: string }; result: SourceRemoveResult };
  /** Opens the project's Discord invite in the browser (a fixed address; the page supplies none). */
  'plugin.report': { params: { id: string }; result: void };
  /** The host layer. `raise` counts a popup in and answers a snapshot of the window's plugin view (null: none shown). The window is the sender's. */
  'layer.raise': { params: Record<string, never>; result: { snapshot: string | null } };
  /** The page painted the snapshot: the live view is hidden. */
  'layer.hide': { params: { focus?: boolean }; result: void };
  /** A popup closed; the last one shows the live view again. `refocus: false` when the popup closed because the page is about to show another view (the old plugin must not get the keyboard back). */
  'layer.lower': { params: { refocus?: boolean }; result: void };
  'palette.query': { params: { q: string }; result: PaletteRow[] };
  /** Runs a plugin command row. Host rows (Home, Open <plugin>) are the page's own. */
  'palette.run': { params: { key: string }; result: void };
  'notify.list': { params: Record<string, never>; result: NotificationItem[] };
  'notify.markRead': { params: Record<string, never>; result: void };
  /** Opens what the notification is about (the plugin's view, or the main window for a host notice), marks it read and tells the plugin (`notifications.onOpened`). */
  'notify.open': { params: { id: string }; result: void };
  /** The user's per-plugin mute (also the tile menu's "Mute notifications"). */
  'notify.mute': { params: { pluginId: string; on: boolean }; result: void };
  'status.list': { params: Record<string, never>; result: StatusRow[] };
  /** Clicks a plugin status row that has a command: the host runs it. */
  'status.run': { params: { id: string }; result: void };
  /** Toast pages (one window per toast, all with the window id `toast`): the notification shown, the page's height, the pointer, dismissal. */
  'toast.item': { params: { id: string }; result: NotificationItem };
  'toast.size': { params: { id: string; height: number }; result: void };
  'toast.hover': { params: { id: string; on: boolean }; result: void };
  'toast.dismiss': { params: { id: string }; result: void };
  /** The user's answer to the prompt on screen. `selected` (character ids from the picker) only with `allow`, and only when characters were asked. `channels` only with `allow` on the channel picker.
   * `trusted` only on an ESI write confirmation: the answering press event's isTrusted; any other prompt takes none (bad_params).
   * `ticked` only with `allow` on an install or update: an Allow of a plugin that is not bundled needs it and a user gesture (not_permitted without).
   * `turnedOn` only with `allow`: the keys of the optional lines that start off (`localNetwork`) and that the user switched on. An Allow that does not name one
   * declines it; a key the prompt shows no line for, one that does not start off or one also in `declined` is bad_params. */
  'prompt.answer': { params: { id: string; decision: 'allow' | 'deny'; selected?: number[]; channels?: string[]; declined?: string[]; turnedOn?: string[]; trusted?: boolean; ticked?: true }; result: void };
  /** The picker's characters (names only ever go to the host page). */
  'prompt.characters': { params: Record<string, never>; result: PromptCharacters };
  /** The prompt this window shows now (a page that has just loaded asks); null when it shows none. */
  'prompt.current': { params: Record<string, never>; result: PromptView | null };
  /** "Add characters" in the picker of a prompt that needs a character and finds none: the host holds the queue, opens the add dialog (as the Characters page's Add card does) and the prompt returns when it closes. */
  'prompt.addCharacters': { params: Record<string, never>; result: void };
  /** Whether a prompt in another window covers this one with the shield (a page that has just loaded asks). */
  'prompt.shielded': { params: Record<string, never>; result: boolean };
  /** The permissions window this window shows now (a page that has just loaded asks): only the main window, which draws it, gets it; null otherwise. */
  'prompt.currentBatch': { params: Record<string, never>; result: PromptBatch | null };
  /**
   * The user's answer to the permissions window: one entry per member, every member exactly once. `ticked` (a member whose view is not `bundled` may be allowed
   * only with it), `selected`, `declined` and `turnedOn` only with `allow`. Any `allow` needs a user gesture. One bad entry refuses the whole answer and nothing resolves.
   */
  'prompt.answerBatch': { params: { id: string; entries: BatchEntryAnswer[] }; result: void };
  /** "Show request" on the notice of a small pop-out: the main window is shown, restored and focused, and draws the prompt `id`. Only the notice's window may ask, only for the prompt on screen. */
  'prompt.toMain': { params: { id: string }; result: void };
  /** The characters page's data (main window and overview window only, like every `characters.*`, `groups.*`, `vault.*` and `round.*` call). */
  'characters.view': { params: Record<string, never>; result: CharactersView };
  'characters.setMode': { params: { mode: 'rows' | 'cards' }; result: void };
  /** The overview shows this character's row (`CharactersView.focus` until the next change event). */
  'characters.focus': { params: { characterId: number }; result: void };
  /** `groupId` may be `ungrouped`. */
  'characters.collapse': { params: { groupId: string; where: 'chips' | 'overview'; collapsed: boolean }; result: void };
  /** One refresh of the presence data now (the overview opened). */
  'characters.refresh': { params: { characterId?: number }; result: void };
  'characters.remove': { params: { characterId: number }; result: void };
  /**
   * The user's new order of the characters: every character id, group by group, as the page shows them (the host keeps it in
   * character-order.json; the chips, the palette and the permission prompt's picker follow it). Distinct positive integers the vault holds;
   * the ones left out keep their order after them.
   */
  'characters.reorder': { params: { ids: number[] }; result: void };
  /** Names from the game's local logs that are not in the vault yet (the wizard's suggestions; names go to the page only here). */
  'characters.suggestions': { params: Record<string, never>; result: string[] };
  /** "Open in its own window": the overview window opens (or comes forward); the page shows Home. Main window only. */
  'characters.popout': { params: Record<string, never>; result: void };
  /** The overview window closes and the main window shows the overview. Overview window only. */
  'characters.back': { params: Record<string, never>; result: void };
  /** Brings the overview window forward when it is open; answers whether it was (the page then does not draw the overview itself). */
  'characters.focusWindow': { params: Record<string, never>; result: boolean };
  /** "Add characters" from the overview window: the main window comes forward and opens the wizard there. */
  'characters.add': { params: Record<string, never>; result: void };
  'groups.create': { params: { name: string }; result: { id: string } };
  'groups.rename': { params: { id: string; name: string }; result: void };
  'groups.remove': { params: { id: string }; result: void };
  /** Puts the character in the group (and out of every other); `null` leaves it in no group. */
  'groups.move': { params: { characterId: number; groupId: string | null }; result: void };
  'vault.retry': { params: Record<string, never>; result: void };
  /** `vault_corrupt` only: the unreadable list is renamed, never deleted, and the vault starts empty. */
  'vault.setAside': { params: Record<string, never>; result: void };
  'vault.setBundle': { params: { bundle: 'standard' | 'allRead' | 'everything' }; result: void };
  /** Starts an add round; answers `busy` while a round is open. `null`: it failed before it opened (the reason arrives as a `round.state` outcome). */
  'round.start': { params: { kind: 'add' }; result: RoundView | null };
  /** With `characterId`: that character only (queued when needed), no chain. Without: the next pending item, and after a success or a Skip the ones behind it in the same dialog, until Cancel, a result that makes no progress, or an empty queue. `null`: nothing pending, or it failed before it opened. */
  'round.reauth': { params: { characterId?: number; resume?: boolean; /** A plugin asked (characters.open, `wizard.open`'s `by`): needs `characterId`; the item is not pinned as the user's own. The host knows which plugin asked; the page never names it. */ byPlugin?: boolean;
    /** With `byPlugin`: the number of the ask (`wizard.open`'s `ask`) this dialog shows; the host adds that ask's plugin's per-character scopes. */ ask?: number;
    /** Settings > Characters' Turn on (main window only): the plugin whose per-character scopes this character's sign-in adds. Needs `characterId`, never beside `byPlugin` or `resume`; the host computes the scopes. */ turnOn?: string;
    /** With `turnOn`, always: the group of the line (`OptionalScopesRow.group`); only that group's scopes are added. */ group?: string }; result: RoundView | null };
  /** The Skip button: ends the open round and, in a re-authorisation, moves on to the next pending item. */
  'round.skip': { params: { roundId: string }; result: void };
  'round.reopen': { params: { roundId: string }; result: void };
  /** Cancel / close the dialog: ends a start that is still waiting for the keychain or opening the browser, skips the open round, and stops a re-authorisation chain. */
  'round.cancel': { params: Record<string, never>; result: void };
  'round.current': { params: Record<string, never>; result: RoundView | null };
  /** The appearance a host page holds right now (the attributes and the stylesheet revision of `appearance.applied`): asked once by every page after it starts listening, so a change that came while the page was loading is not lost. */
  'appearance.current': { params: Record<string, never>; result: AppearanceApplied };
  /** A host page reports whether its system asks for reduced motion (`prefers-reduced-motion`); any window may call. The host resolves the level. */
  'appearance.systemMotion': { params: { reduce: boolean }; result: void };
  /** What Settings > Appearance shows: the effective look, the stored choice, every theme card and package, the bundled offers. */
  'appearance.view': { params: Record<string, never>; result: AppearanceView };
  /** Changes the theme, the accent (of the theme named in the same call, else the stored one), the fonts, the density, the motion choice (`null` follows the system) or the text size (exactly one step, `bad_params` otherwise); checked as a whole, saved in one write. Main window only. */
  'appearance.set': { params: { theme?: string; accent?: string; fonts?: Partial<Record<'display' | 'body' | 'mono', FontKey | null>>; density?: 'normal' | 'compact'; motion?: 'full' | 'reduced' | 'off' | null; textSize?: TextSizePct }; result: void };
  /** Opens the host's file picker (one at a time: `busy`) and adds the theme package the user picks. Needs a user gesture in the page (`not_permitted` without). Main window only. */
  'appearance.addFile': { params: Record<string, never>; result: AddReply };
  /** Turns a bundled package on (no copy). Main window only. */
  'appearance.addBundled': { params: { id: string }; result: AddReply };
  /** Deletes an added package, or turns a bundled one off. Main window only. */
  'appearance.remove': { params: { id: string }; result: void };
  /** The licence of an active package: its SPDX id and its text (null when it has none). */
  'appearance.license': { params: { id: string }; result: { spdx: string | null; text: string | null } };
  /** Where toasts show and the monitors to pick from (Settings > Notifications). Main window only. */
  'toastpos.get': { params: Record<string, never>; result: ToastPosView };
  /** Changes the screen, the corner or the monitor (`monitor` is a `MonitorView.n`; `not_found` when no such monitor). Checked as a whole. Main window only. */
  'toastpos.set': { params: { screen?: 'game' | 'main' | 'monitor'; corner?: Corner; monitor?: number }; result: void };
  /** Shows one sample toast, never listed and never muted, and answers where it showed: the monitor as "<n> <name>" and the corner. Main window only. */
  'toastpos.test': { params: Record<string, never>; result: { monitor: string; corner: Corner } };
  /** The OS settings the page shows. Main window only. */
  'os.get': { params: Record<string, never>; result: OsView };
  /** Changes the fields present (checked as a whole; `hotkeyPath: 'x11'` and unknown fields are refused or ignored). Main window only. */
  'os.set': { params: { closeToTray?: boolean; startHidden?: boolean; hotkeyPath?: 'auto' | 'portal'; extraWindowClasses?: string[] }; result: void };
  /** "Item images" (Settings > Privacy): whether the host fetches item pictures from images.evetech.net (default on). Main window only. */
  'itemImages.get': { params: Record<string, never>; result: { on: boolean } };
  /** Turns "Item images" on or off; `on` must be a boolean. Main window only; never a plugin method. */
  'itemImages.set': { params: { on: boolean }; result: void };
  /** The hotkey rows with their states. Main window only. */
  'hotkeys.list': { params: Record<string, never>; result: HotkeysView };
  /** Opens the desktop portal's shortcut dialog (`unavailable` when the portal is older than version 2). Main window only. */
  'hotkeys.configurePortal': { params: Record<string, never>; result: void };
  /** The saved thumbnail spots of every plugin granted overlays (a plugin with none has no items). Main window only. */
  'overlays.saved': { params: Record<string, never>; result: SavedLayoutView[] };
  /** Forgets the saved spot of `key`, or every saved spot of the plugin without one; open overlays move to the default spot. `not_found` for an unknown plugin. Main window only. */
  'overlays.reset': { params: { pluginId: string; key?: string }; result: { forgotten: number } };
  /** Settings > Privacy: every registered plugin with the rows its manifest declares. Main window only. */
  'privacy.list': { params: Record<string, never>; result: PrivacyPlugin[] };
  /** Takes one part of a plugin's grant back. A running plugin loads again with the narrowed grant; Characters also clears its stored data. `bad_params`: a kind the plugin does not declare. */
  'privacy.revoke': { params: { pluginId: string; kind: RevokeKind; /** A Characters revoke: also delete the plugin's database file (omitted: only its owned rows). */ deleteOwn?: boolean }; result: void };
  /** Asks again, through the permission prompt, for exactly the revoked `kinds`. Answers when the question is on its way; the page follows `privacy.changed`. */
  'privacy.allow': { params: { pluginId: string; kinds: RevokeKind[] }; result: void };
  /** "Edit permissions": asks again for everything declared and not granted (the revoked parts, then a denied update). */
  'privacy.edit': { params: { pluginId: string }; result: void };
  /**
   * The switch of one optional item (optional permissions). `key` names an item of the manifest's optional set ('esi:<scope>', 'network:<origin>', 'clipboard:read' or
   * 'notifications'), else `bad_params`. `on` needs a user gesture and opens the permission prompt (the plugin's open question is brought forward instead); the rows follow
   * `privacy.changed`, also after a No. Off needs no gesture and no question: the item leaves the grant, and the call answers once it is on the disk. `unavailable`: the host has no such action.
   */
  'privacy.setOptional': { params: { pluginId: string; key: string; on: boolean }; result: void };
  /** Settings > AI: the providers, the default, every plugin that declares AI with its policy and use, the prices and the data key state. Main window only, like every `ai.*` call. */
  'ai.get': { params: Record<string, never>; result: AiSettingsView };
  /** Adds a provider (no `entry.id`) or updates one. `key`: undefined keeps the saved key, null removes it (send undefined for a provider with no key), a string saves it in the keychain (write-only: no call ever gives it back). A save whose key cannot be written changes nothing: `keychain_unavailable`. */
  'ai.provider.save': { params: { entry: AiProviderInput; key?: string | null }; result: AiSaveResult };
  /** Deletes the provider's saved key, then removes the provider; policies that named it go back to 'default'. A key that cannot be deleted (keychain locked) keeps the provider: `keychain_unavailable`. */
  'ai.provider.remove': { params: { id: string }; result: true | { ok: false; reason: 'keychain_unavailable' } };
  /** Test connection: asks the provider for its model list with the saved key. `not_found` for an unknown id. */
  'ai.provider.test': { params: { id: string }; result: AiTestResult };
  /** Fetch list: the provider's models (the first 512 at most; `truncated` when it had more). */
  'ai.provider.models': { params: { id: string }; result: { ok: true; models: AiModelView[]; truncated: boolean } | { ok: false; text: string; reason: Exclude<AiTestReason, 'ok'> } };
  'ai.default.set': { params: { id: string | null }; result: true };
  /** Changes a plugin's provider choice, monthly cap or turns per ask: the fields sent, merged into the saved policy in one write. `bad_params` for a policy with no field or an unknown one. `not_found` for a plugin that does not declare AI; `bad_params` for a cap that is not a positive whole number or a provider that is not 'default', 'all' or saved. A change to 'claude-cli' needs a user gesture (`not_permitted` without); a request without `providers` keeps the saved provider and needs none. `askTurns` (a whole number from 1 to 30) is `bad_params` when it is another value or the plugin does not provide `evecyno.aichat`; it needs no gesture. A change of the provider, the cap or the turns ends the gesture grants the plugin holds. */
  'ai.plugin.set': { params: { pluginId: string; policy: AiPolicyPatch }; result: true };
  /** Adds the prices sent to the user's own, or replaces those with the same key; the others stay (null: back to the bundled list). `bad_params` for an empty list, or for more than 256 in all. Keys are `anthropic:<prefix>` or `openai-compatible:<prefix>`. */
  'ai.prices.set': { params: { prices: Record<string, AiPrice> | null }; result: true };
  /** The consent: starts nothing, creates the one claude-cli provider (`path` is the user's executable, '' searches PATH). Main window only; never a plugin. */
  'ai.claudeCli.enable': { params: { path: string }; result: { ok: true } | { ok: false; reason: 'bad_params' } };
  /** Off again: the provider and the consent go. */
  'ai.claudeCli.disable': { params: Record<string, never>; result: true };
  /** Saves (a string) or removes (null) the EVE data key in the keychain. Write-only. */
  'ai.dataKey.set': { params: { key: string | null }; result: { ok: true } | { ok: false; reason: 'keychain_unavailable' | 'bad_params' } };
  /** Settings > Plugins: every registered plugin in home order. Main window only. */
  'plugins.list': { params: Record<string, never>; result: PluginRow[] };
  /** Uninstalls an installed plugin with its data. Answers with the final state (`done` or `failed`; a rerun resumes at the failed step); `uninstall.state` reports each step. `not_found`, `not_permitted` (not removable). Main window only. */
  'plugins.uninstall': { params: { id: string }; result: UninstallState };
  /** Settings > Plugins > a plugin's settings: the form drawn from its schema with its values. `not_found`. Main window only. */
  'plugin.settingsForm': { params: { id: string }; result: FormView };
  /** The form's Play. `heard` is false when the plugin is not running. */
  'plugin.previewSetting': { params: { id: string; key: string; values: Record<string, unknown> }; result: { heard: boolean } };
  /** Saves settings atomically: every key is checked first, then one write. `errors` maps a key to its message; empty means saved. `bad_params`, `not_found`. Main window only. */
  'plugin.saveSettings': { params: { id: string; values: Record<string, unknown> }; result: { errors: Record<string, string> } };
  /** The developer setting and its folder plugin. Main window only (every `dev.*` call). */
  'dev.state': { params: Record<string, never>; result: DevFolderView };
  /** Switches "Load a plugin from a folder": on loads the chosen folder (and watches it), off unloads its plugin. `bad_params` without a boolean. */
  'dev.setOn': { params: { on: boolean }; result: DevFolderView };
  /** Opens the host's folder picker; a picked folder replaces the chosen one (loaded while the setting is on). A closed picker changes nothing. */
  'dev.pickFolder': { params: Record<string, never>; result: DevFolderView };
  /** Reads the folder again now (as a change in it does). */
  'dev.reload': { params: Record<string, never>; result: DevFolderView };
  /** The Clipboard row's switch: starts or stops watching the clipboard for a plugin granted `clipboard`. `not_permitted` without the grant, and for on without a user gesture (off needs none). */
  'clipboard.setWatch': { params: { pluginId: string; on: boolean }; result: void };
  /** The labels of the scopes an add round would ask for now (the wizard's step 2). Main window only. */
  'round.scopes': { params: Record<string, never>; result: string[] };
  /** The dialog opened (true) or closed (false): the host hides the plugin overlays meanwhile ( reason `wizard`). A page that has just loaded sends false. Main window only. */
  'wizard.state': { params: { open: boolean }; result: void };
  /** A `wizard.open` that was asked for before this page was up (the host keeps one and hands it over once). Main window only. */
  'wizard.pending': { params: Record<string, never>; result: { mode: 'add' | 'reauth'; characterId?: number; by?: string; ask?: number } | null };
  /** The timeout and wrong-character screens' Skip: the stopped item, named by `characterId`, is skipped (`not_found` when it is not pending); with `chain` the queue goes on with the next one. */
  'round.skipStopped': { params: { chain: boolean; characterId: number }; result: RoundView | null };
  /** Settings > About: the app version. Main window only. */
  'about.info': { params: Record<string, never>; result: { version: string } };
  /** "Join the Discord": the host opens the project's invite in the browser (a fixed address; the page supplies none). Main window only. */
  'about.open': { params: { what: 'discord' }; result: void };
  /** Whether the first-run wizard opens now. Answers once the host knows whether the vault has characters. Main window only. */
  'onboarding.state': { params: Record<string, never>; result: { show: boolean } };
  /** Step 2: every installed plugin with its summary line. Main window only. */
  'onboarding.plugins': { params: Record<string, never>; result: OnboardingPlugin[] };
  /** Step 2's switch: the plugin is enabled or disabled now (the same as `plugin.enable`). On needs a user gesture and an open wizard (`not_permitted` otherwise); off needs neither. */
  'onboarding.setPlugin': { params: { id: string; on: boolean }; result: void };
  /** The wizard closed (finished or skipped): it never shows again and the permission prompts that waited come one by one. */
  'onboarding.finish': { params: { skipped: boolean; later?: boolean }; result: void };
}

/** One row of the first-run wizard's plugin step. */
export interface OnboardingPlugin {
  id: string; name: string; colorClass: string; description: string;
  /** The permission prompt's pinned summary: the titles of the permission lines it will ask for, joined with " · " (empty: it asks for nothing). */
  summary: string;
  /** The summary is empty and the plugin has optional items: the row says "Nothing required" (no items at all: "Asks for" and "Nothing"). */
  optionalOnly?: boolean;
  on: boolean;
}

export type FontKey = 'space-grotesk' | 'figtree' | 'jetbrains-mono' | 'system';
/** One selectable theme (Cyno first, then every valid theme of every active package). `suggests` holds font display names ("Figtree"). */
export interface ThemeCard {
  key: string; name: string; scheme: 'dark' | 'light'; radius: number; packageId: string | null;
  suggests: Record<'display' | 'body' | 'mono', string>; accents: { id: string; name: string; low: boolean }[]; defaultAccent: string | null;
}
/** An active package. `themes` counts its valid themes and can be 0 (refusals only); the package is listed so it can be removed. */
export interface ThemePackageView {
  id: string; name: string; author: string; version: string; themes: number; license: string | null; hasLicenseText: boolean;
  source: 'added' | 'bundled'; refused: { theme: string; variant?: string; reason: string }[];
}
/**
 * `theme`: the effective theme key; `chosen`: the stored one (they differ while `fallback`). `fonts`: the user's choice per role (null: the
 * theme's). `resolvedFonts`: the font display name in effect per role ("Figtree", "System default").
 */
export interface AppearanceView {
  theme: string; chosen: string; fallback: boolean; accent: string | null;
  fonts: Record<'display' | 'body' | 'mono', FontKey | null>; resolvedFonts: Record<'display' | 'body' | 'mono', string>;
  density: 'normal' | 'compact'; densityAvailable: boolean;
  /** The motion level: resolved `level`, the stored `choice` (null follows the system) and what the system asks for. */
  motion: { level: 'full' | 'reduced' | 'off'; choice: 'full' | 'reduced' | 'off' | null; systemReduce: boolean }; themes: ThemeCard[]; packages: ThemePackageView[];
  offers: { id: string; name: string; version: string; themes: number }[]; readOnly: boolean;
  /** The text size in percent (100 by default, and while `readOnly`). */
  textSize: TextSizePct;
  /** Every step in ascending order; `fits` is false when the main window's display cannot hold that step's scaled minimum window size. */
  textSizes: { pct: TextSizePct; fits: boolean }[];
}
/** The text size steps in percent (the host's `TEXT_SIZES`, `src/textsize.ts`; a selftest keeps the two the same). */
export type TextSizePct = 90 | 100 | 110 | 125 | 150;
/** `cancelled`: the picker was closed without a file. `refused` lists the themes and variants the rules left out. */
export interface AddReply {
  result: 'added' | 'updated' | 'already' | 'cancelled'; id?: string; name?: string; themes?: number;
  refused?: { theme: string; variant?: string; reason: string }[];
}

/** The appearance a host page shows: the managed `<html>` attributes (`data-theme`, `data-accent`, `data-density`, `data-motion`, `data-font-*`) and the revision of `themes.css`. */
export interface AppearanceApplied { attrs: Record<string, string>; cssRev: number }

/** Host-to-page events: `event -> payload`. */
export interface HostEvents {
  'window.state': WindowState;
  'view.state': { pluginId: string; state: ViewState };
  'home.changed': HomeItem[];
  /** The index state or the catalog moved (to the main window). */
  'market.changed': MarketView;
  /** A step of an install (to the main window). */
  'market.install.state': MarketInstallState;
  /** The plugin updates changed (a row, a phase, the switch or the index state; to the main window). */
  'market.updates.changed': PluginUpdatesView;
  /** A pop-out's "Back to main window": the main page shows the plugin's full view. */
  'view.show': { pluginId: string };
  /** The overview window went back to the main window: the main page shows the overview. */
  'overview.show': Record<string, never>;
  /** A plugin's `characters.open` (API 1.17.0): the main page shows the Characters page (its own window when it has one), focused on `focus` when given. */
  'characters.show': { focus?: number };
  /** The main window shows the add-characters wizard (`mode` add, the default) or the re-authorisation dialog (`reauth`: the status row). */
  'wizard.open': { mode?: 'add' | 'reauth'; /** With `reauth`: that character only (a hover card, an overview row, the own window). */ characterId?: number; /** With `reauth` and `characterId`: a plugin asked (characters.open); its name, which the dialog shows ("Asked by <name>."). */ by?: string;
    /** With `by`: the host's number for this ask; the dialog sends it back with `round.reauth { byPlugin: true, ask }` */ ask?: number };
  /** Ctrl+K inside a plugin view: the page opens the palette. */
  'palette.open': Record<string, never>;
  /** A notification was posted (or an existing one updated: same id). */
  'notify.added': NotificationItem;
  /** The whole list changed (read marks): newest first. */
  'notify.changed': NotificationItem[];
  'status.changed': StatusRow[];
  /** The prompt this window shows (null: none). Sent to one window only. */
  'prompt.show': PromptView | null;
  /** The permissions window the main window shows (null: none). Sent to the main window only; while it is up that window's `prompt.show` is null, and the reverse. */
  'prompt.batch': PromptBatch | null;
  /** A toast is about to close: its page plays the 120 ms leave fade (`.mo-leave`); the host closes the window 150 ms later. Sent to the toast pages only; each page filters by id. */
  'toast.leave': { id: string };
  /** A prompt shows in another window: this one covers its plugin slot with the shield. */
  'prompt.shield': boolean;
  /** The characters view changed (coalesced to one per 250 ms). Sent to the main window and the overview window only. */
  'characters.changed': CharactersView;
  /** The sign-in round the dialog shows (null: none), with how the round before it ended. Same windows. */
  'round.state': { round: RoundView | null; outcome?: RoundOutcome };
  /** The theme, accent, density or fonts changed (or `themes.css` did): sent to every attached host page. */
  'appearance.applied': AppearanceApplied;
  /** The toast position or the monitors changed (a set, or a display was added, removed or changed). Sent to the main window. */
  'toastpos.changed': ToastPosView;
  /** An OS setting or the tray state changed. Sent to the main window. */
  'os.changed': OsView;
  /** "Item images" was turned on or off. Sent to the main window. */
  'itemImages.changed': { on: boolean };
  /** A plugin's saved thumbnail spots changed. Sent to the main window. */
  'overlays.changed': SavedLayoutView[];
  /** A hotkey was registered, released or changed state. Sent to the main window. */
  'hotkeys.changed': HotkeysView;
  /** A grant, a revoke, the clipboard switch or the sign-in pause changed what Settings > Privacy shows. Sent to the main window. */
  'privacy.changed': PrivacyPlugin[];
  /** Anything Settings > AI shows changed: a provider, a key state, the default, a policy, a plugin's grant or use, the prices, the data key. Sent to the main window. */
  'ai.changed': AiSettingsView;
  /** The rows of Settings > Plugins changed. Sent to the main window. */
  'plugins.changed': PluginRow[];
  /** The developer setting, its folder or its plugin changed. Sent to the main window. */
  'dev.changed': DevFolderView;
  /** An uninstall started a step, failed or finished. Sent to the main window. */
  'uninstall.state': UninstallState;
}

/** The error a failed call reaches the page as. `code` is one of the dispatcher's API codes. */
export type HostError = { code: string; message: string };

/** What `host:call` answers (the page-side bridge unwraps it into a resolved value or a rejection with HostError). */
export type HostReply = { ok: true; result: unknown } | { ok: false; error: HostError };

/** What the preload exposes as `window.evecyno`. */
export interface EvecynoApi {
  call(method: string, params?: unknown): Promise<unknown>;
  on(event: string, fn: (data: unknown) => void): () => void;
}

// ---- Settings > Updates: the app updater  ------------------------------------------------------------------
// The page's copies of the updater's types (this file cannot import main-process code); hostui/updates.ts fails the build when they drift.

/** How this copy was installed: `appimage` and `nsis` update themselves, `portable` and `dev` only tell (the updater's InstallKind). */
export type AppInstallKind = 'appimage' | 'nsis' | 'portable' | 'dev';
/** Why a check or an install did not end well (the updater's UpdateError). */
export type AppUpdateError = 'offline' | 'unavailable' | 'verify_failed' | 'rollback' | 'bad_manifest' | 'too_large' | 'hash_mismatch' | 'disk' | 'unconfigured' | 'install_failed';
/**
 * The app updater's state (the updater's UpdateState). `checkedAt`: ms since the epoch; null when no check ran. `notes` (the release notes of
 * a signed manifest, at most 2000 characters) is plain text: render it with dom.text, never as HTML.
 */
export type AppUpdateState =
  | { phase: 'idle' } | { phase: 'checking' } | { phase: 'current'; checkedAt: number }
  | { phase: 'available'; version: string; notes: string; checkedAt: number }
  | { phase: 'downloading'; version: string; received: number; total: number }
  | { phase: 'ready'; version: string }
  | { phase: 'manual'; version: string; reason: 'not_writable' | 'portable' | 'dev' | 'unsupported' }
  | { phase: 'error'; reason: AppUpdateError; checkedAt: number | null };
/**
 * What Settings > Updates draws for the app: this build's version and install kind, "Update automatically" (`auto`) and "Check for
 * updates" (`check`), `latest` = the newest verified release (null before any; `released` is UTC, `YYYY-MM-DDTHH:MM:SSZ` with optional
 * milliseconds `.sss` before the Z, as the manifest's isReleased accepts), the state and the channel.
 */
export type AppUpdateView = {
  version: string; kind: AppInstallKind; auto: boolean; check: boolean; latest: { version: string; released: string } | null;
  /** Present (true) while updates.json is locked and the user has not chosen in this run: the two switches are not known, so the page does not claim "off". */
  unread?: true;
  state: AppUpdateState; channel: 'stable';
};
export interface HostCalls {
  /** The app's update view. Main window only (every `updates.*` call); `unavailable` when this start runs no updater (a --test= mode). */
  'updates.app': { params: Record<string, never>; result: AppUpdateView };
  /**
   * One check now (with "Update automatically" on, the download too): answers when it ended. A check the schedule runs at that moment is
   * followed by one more; with "Check for updates" off nothing is sent and the view comes back as it is.
   */
  'updates.checkNow': { params: Record<string, never>; result: AppUpdateView };
  /**
   * "Download now" (a user gesture only;): in `available` with "Check for updates" on, a fresh check and the download
   * of the release the host holds (never one the page names), verified and staged as an automatic one is, so it installs at quit with
   * "Update automatically" off; answers when it ended. In any other state nothing is sent and the view comes back as it is.
   */
  'updates.downloadNow': { params: Record<string, never>; result: AppUpdateView };
  /** "Update automatically": on to off drops a downloaded update; already off, a Download now file stays (on, then off, drops it). */
  'updates.setAuto': { params: { on: boolean }; result: void };
  /** "Check for updates" (the app checks and the plugin index checks): off ends a check in flight, on checks once now. */
  'updates.setCheck': { params: { on: boolean }; result: void };
  /** "Restart now" (a user gesture only): `restarting` when the install at quit will run; the app then quits and starts the new version. */
  'updates.restartNow': { params: Record<string, never>; result: { restarting: boolean } };
}
export interface HostEvents {
  /** The app's update view changed (its state, a switch, a newly seen release). Sent to the main window. */
  'updates.app.changed': AppUpdateView;
}
