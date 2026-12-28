// The one table of UI strings, grouped by state id, so a later translation touches one file.
// Texts are verbatim from the design boards (design/board-*-2026-11-03.html); test/boards-helper.test.ts compares every entry with the board
// text, so an edit here that is not an edit of the board fails. A copy-only change that differs from a board needs a line in the desktop repo's
// docs/open_design_sync/divergence.md: the two edits below that differ carry "DIVERGES".
// Dynamic parts are function parameters; the caller formats numbers and times (logic/format.ts, view/time.ts) and passes the text.
// Append-only by section: a new `S<nn>` block goes at the end, and the other blocks keep their order and text.
// The `S<nn>` names are the screen and state ids used as the keys of the blocks below.

/** A count with its noun: `1 item`, `2 items`, `0 items`. A formatted number is fine; only `1` takes the singular. */
const counted = (n: number | string, one: string, many = `${one}s`): string => `${n} ${String(n) === '1' ? one : many}`;

// ---- S01 Welcome ----------------------------------------------------------------------------------------------------------------
export const S01 = {
  title: 'Assets',
  p1: 'Assets keeps a list of everything your characters own on this computer, so you can find any item, see what is in each place and what it is worth.',
  // The sharing board (design/board-m3-sharing-2026-12-04.html) draws this paragraph; the first-run board's older text is p2Board (superseded).
  p2: "It reads your characters' assets, wallet, market orders, industry jobs, contracts and structure names from ESI through EVE-Cyno. It has no internet access of its own. Other plugins see only what you allow in Assets' settings.",
  p2Board: "It reads your characters' assets, wallet, market orders, industry jobs, contracts and structure names from ESI through EVE-Cyno. It has no internet access of its own and sends nothing anywhere.",
  p3: 'When you remove a character from EVE-Cyno, everything read for it is deleted from here. Your own filters, custom prices and place names stay.',
  p4: 'It uses up to 1 GB of disk. Settings > Privacy shows how much.',
  listHeading: (n: number) => `Characters it will read (${n})`,
  note: "To leave a character out, change this plugin's characters in Settings > Privacy.",
  start: 'Start first sync',
} as const;

// ---- S02 No characters ----------------------------------------------------------------------------------------------------------
export const S02 = {
  title: 'No characters',
  body: "Assets cannot see any character. Add a character in EVE-Cyno's Characters page, or give this plugin more characters in Settings > Privacy.",
} as const;

// ---- Failed calls, in the user's words -------------------------------------------------------------------------------------------
/** What went wrong with a call, as a sentence start without the full stop. `code` is an ESI status, `timeout`, or the word the host refused with;
 *  `note` the stored text. A raw code never appears in it, and a host or broker refusal is not blamed on ESI. */
export function reasonText(code: string, note: string | null): string {
  if (/^\d+$/.test(code)) return `ESI error ${code}`;
  switch (code) {
    case 'timeout': return 'ESI did not answer in time';
    case 'unavailable': return 'EVE-Cyno could not reach ESI';
    case 'bad_params': return 'EVE-Cyno sent a request ESI cannot accept';
    case 'not_permitted': return 'This plugin is not allowed to read that';
    case 'not_found': return 'The character is not known to EVE-Cyno';
    case 'rate_limited': return "EVE-Cyno is slowing this plugin's calls down";
    case 'bad_book': return 'The price list from ESI could not be read';
    case 'internal': return note !== null && /^malformed/i.test(note) ? "ESI's answer could not be read" : 'EVE-Cyno failed internally';
    // The stored note of an items read that could not be written. Said as a clause of `S33_M2.unreadable`.
    case 'store': return 'EVE-Cyno could not store them';
    default: return 'EVE-Cyno could not complete the request';
  }
}
/** `reasonText` for the first-sync card: an ESI status is said in words too (the code stays in the line's title). */
export function plainReason(code: string, note: string | null): string {
  if (/^5\d\d$/.test(code)) return 'ESI is having trouble right now';
  if (/^\d+$/.test(code)) return 'ESI refused the request';
  return reasonText(code, note);
}
/** The code and stored text of a host refusal, for a tooltip (never the visible sentence). Null for an ESI status, a timeout or an unreachable service. */
export function reasonDetail(code: string, note: string | null): string | null {
  if (/^\d+$/.test(code) || code === 'timeout' || code === 'unavailable') return null;
  return note ? `${code}: ${note}` : code;
}

// ---- S03 First sync -------------------------------------------------------------------------------------------------------------
export const S03 = {
  title: 'Getting your assets',
  estimateUnknown: 'Working out how long this takes…',
  estimateMinutes: (n: number) => `About ${n} more minutes.`,
  estimateOneMinute: 'About a minute more.',
  /** Every character is done or failed, and a failed one waits for Try again: no time to promise. */
  estimateStalled: 'Waiting for you: press Try again.',
  /** A failed character is retried by the engine itself (5xx ladder, timeout, unavailable, retrying later). */
  estimateTrouble: 'ESI had trouble. EVE-Cyno tries again by itself, or press Try again.',
  /** The same, with the time the engine tries again (the status line's retry time). */
  estimateTroubleAt: (at: string) => `ESI had trouble. EVE-Cyno tries again at ${at}, or press Try again.`,
  estimateNoList: (n: number) => `${n} ${n === 1 ? 'character has' : 'characters have'} no asset list.`,
  estimateReauth: (n: number) => `Waiting for you: re-authorise ${n} ${n === 1 ? 'character' : 'characters'}.`,
  estimateDone: 'Every asset list is in.',
  open: 'Open Assets',
  placesNote: 'Places may take longer: EVE-Cyno looks up at most 5 structures a minute.',
  usable: 'You can use Assets now for the characters that are done.',
  /** Every character's list is in. */
  usableAll: 'Your assets are ready.',
  assetsPage: (page: number, pages: number) => `Assets: page ${page} of ${pages}`,
  /** A run is in flight and no page is back yet. */
  assetsReading: 'Reading your assets…',
  /** Another character's run goes first (one asset run at a time); a failed run waiting for its retry with nothing ahead says assetsRetryWait. Never the word "waiting": users read it as a hang. */
  assetsWaiting: 'Assets: next in line',
  /** The run failed or was cut off and nothing else is ahead: the engine starts it again by itself (never "next in line" with nothing ahead). */
  assetsRetryWait: 'Assets: trying again soon',
  /** A refused or failed first call, in plain words (reasonText); the code is only in the title of the line. */
  assetsError: (code: string, note: string | null) => `Assets: error. ${plainReason(code, note)}.`,
  assetsRetrying: 'Assets: trying again…',
  tryAgain: 'Try again',
  tryingAgain: 'Trying again…',
  assetsDone: (items: string) => `Assets: done, ${counted(items, 'item')}`,
  assetsNothing: 'Assets: nothing owned',
  names: (done: number, total: number) => `Ship and container names: ${done} of ${total}`,
  places: (done: number, total: number) => `Places: ${done} of ${total} looked up`,
  business: (done: number, total: number) => `Wallet, orders, jobs, contracts: ${done} of ${total}`,
  prices: { loading: 'Prices (ESI average): loading', done: 'Prices (ESI average): done' },
  /** `what` is the data in lower case: `assets`, `orders`, ... (`<Data> not granted`). */
  notGranted: (what: string) => `${what.charAt(0).toUpperCase()}${what.slice(1)} not granted`,
  notGrantedNote: (who: string, what: string) => `${who} has not allowed EVE-Cyno to read ${what}. Re-authorise it in Characters to add it.`,
  needsReauth: 'Needs re-authorising',
  needsReauthNote: (who: string) => `Re-authorise ${who} in Settings > Characters. Its data is read after that.`,
  /** Polite live-region line when a character finishes its assets. */
  announceRead: (who: string, items: string) => `${who}: ${counted(items, 'item')} read.`,
} as const;

// ---- S04 Partly synced (banner; the Worth tag is S23) --------------------------------------------------------------------------
export const S04 = {
  banner: (done: number, total: number) => `First sync: ${done} of ${counted(total, 'character')} done. Totals are partial until it ends.`,
  showProgress: 'Show progress',
} as const;

/** `12 min` -> `12 min ago`; `just now` stays as it is. */
const agoText = (age: string): string => (age === 'just now' ? age : `${age} ago`);

// ---- S05 Nothing owned ----------------------------------------------------------------------------------------------------------
export const S05 = {
  title: 'Nothing here',
  /** One character in scope; `due` is the formatted time of that character's assets next_due_at. */
  one: (who: string, due: string) => `${who} owns nothing that ESI reports. ESI updates assets about once an hour; the next update is due at ${due}.`,
  group: 'These characters own nothing that ESI reports.',
  groupScope: (name: string) => `Group: ${name}`,
} as const;

// ---- S36 Status line ------------------------------------------------------------------------------------------------------------
// `at` and `next` are time texts from inSentence(): in the UTC basis they end in " UTC" (DIVERGES from the board, which shows
// local times only: "Synced at 14:20 UTC · ...").
export const S36 = {
  synced: (at: string, characters: number, next: string) => `Synced at ${at} · ${counted(characters, 'character')} · next update about ${next}`,
  syncedAttention: (at: string, n: number) => (n === 1 ? `Synced at ${at} · 1 character needs attention` : `Synced at ${at} · ${n} characters need attention`),
  /** `who` empty: the name part is left out (no `· :`). */
  syncing: (done: number, total: number, who: string, page: number, pages: number) => `Syncing ${done} of ${counted(total, 'character')} · ${who === '' ? '' : `${who}: `}assets page ${page} of ${pages}`,
  /** The run in progress reads blueprints. */
  syncingBlueprints: (done: number, total: number, who: string, page: number, pages: number) => `Syncing ${done} of ${counted(total, 'character')} · ${who === '' ? '' : `${who}: `}blueprints page ${page} of ${pages}`,
  /** Characters whose blueprints were not read completely. */
  syncedPartial: (at: string, characters: number, n: number, next: string) => `Synced at ${at} · ${counted(characters, 'character')} · ${n} not read completely · next update about ${next}`,
  upToDate: (next: string) => `Up to date. ESI's next asset update is due about ${next}.`,
  paused: 'Background sync is paused in Settings.',
  /** The polite announcement at the end of a sync cycle (board-sync note). */
  finished: (n: number) => `Sync finished. ${counted(n, 'character')} updated.`,
  details: 'Details',
  /** `age` is `fmtAge()`: `12 min`, `just now`. "just now" takes no "ago". */
  prices: (age: string) => `Prices: ESI average, fetched ${agoText(age)}. Not a sell price.`,
  pricesStale: (age: string) => `Prices: ESI average, fetched ${agoText(age)}, stale. Not a sell price.`,
} as const;

// ---- S37 Sync details (rows: Assets, Names, Places, Prices and the business kinds) -----------------------------------------------------
export const S37 = {
  title: 'Sync',
  columns: ['Character', 'Data', 'State', 'Last update', 'Next', 'Note', 'Action'],
  tryAgain: 'Try again',
  syncNow: 'Sync now',
  close: 'Close',
  data: {
    assets: 'Assets', names: 'Names', places: 'Places', wallet: 'Wallet', journal: 'Journal', transactions: 'Transactions', orders: 'Orders', jobs: 'Jobs',
    contracts: 'Contracts', prices: 'Prices', orderHistory: 'Order history', contractItems: 'Contract items',
    /** A character's own roles read and the corporation reads of its corporation. */
    roles: 'Roles', corpAssets: 'Corp assets', divisions: 'Divisions', corpOrders: 'Corp orders', corpJobs: 'Corp jobs', corpWallets: 'Corp wallets',
  },
  /** S38: the `<data>` of `<name> has not allowed reading <data>.` for a business kind (the wallet scope covers three kinds). */
  grantWord: { wallet: 'its wallet', journal: 'its wallet', transactions: 'its wallet', orders: 'orders', orders_history: 'orders', contract_items: 'contracts', jobs: 'industry jobs', contracts: 'contracts' },
  state: {
    current: 'Current', syncing: 'Syncing', waiting: 'Waiting', incomplete: 'Incomplete', error: 'Error', paused: 'Paused',
    needsReauth: 'Needs re-authorising', notGranted: 'Not granted', neverSynced: 'Never synced', noRole: 'No role',
  },
  /** The Prices row belongs to no character: its Character cell says so. */
  pricesWho: 'All characters',
  pricesNever: 'Not loaded yet.',
  noteReauth: (who: string) => `Re-authorise ${who} in Settings > Characters.`,
  notePlacesNotGranted: (who: string) => `${who} has not allowed reading structures. Re-authorise it in Characters to add it.`,
  /** `what` is one of the S38 data words: `assets`, `its wallet`, `orders`, `industry jobs`, `contracts`, `structures`. */
  noteNotGranted: (who: string, what: string) => `${who} has not allowed reading ${what}. Re-authorise it in Characters to add it.`,
  noteEsiError: (code: number) => `ESI error ${code}.`,
  /** A failed call that is not an ESI status, a timeout or "could not reach": the plain words of reasonText, with a full stop. */
  noteReason: (code: string, note: string | null) => `${reasonText(code, note)}.`,
  noteTimeout: 'ESI did not answer in time.',
  noteUnreachable: 'EVE-Cyno could not reach ESI.',
  footer: 'ESI refreshes assets every hour, orders every 20 minutes, jobs and contracts every 5 minutes and wallets every 2 minutes. Sync now cannot make it faster.',
} as const;

// ---- S38 Needs attention --------------------------------------------------------------------------------------------------------
export const S38 = {
  /** Names the characters to re-authorise (at most two named when there are more than three) and where: the banner is the instruction. */
  banner: (who: readonly string[], since: string) => {
    const list = who.length <= 3 ? (who.length < 2 ? who.join('') : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`) : `${who[0]}, ${who[1]} and ${who.length - 2} more`;
    return `Re-authorise ${list} in Settings > Characters. Data from ${since}.`;
  },
  details: 'Details',
  ownerMark: '!',
  /** Owner cell tooltip and the visually hidden text after the owner name. */
  ownerNote: (since: string) => `Data from ${since}: needs re-authorising.`,
  ownerHidden: (since: string) => `, data from ${since}: needs re-authorising.`,
  tooltipTitle: (who: string) => `${who} needs re-authorising.`,
} as const;

// ---- S39 Incomplete -------------------------------------------------------------------------------------------------------------
export const S39 = {
  chip: 'Incomplete',
  pageFailed: (page: number, pages: number, kept: string, retry: string) => `Page ${page} of ${pages} failed. The list from ${kept} is kept. Trying again at ${retry}.`,
  changedWhileRead: (retry: string) => `ESI changed the list while it was read. Trying again at ${retry}.`,
  /** A run that failed on the database write (error_note 'store'): the board has no S39 note for it, so this is the S41 "A write failed" banner text verbatim. */
  storeFailed: (retry: string) => `Assets could not save the last update. It tries again at ${retry}.`,
  /** The same failure when the store only refused for being busy (error_code 'busy'): nothing is wrong, the job retries by itself. */
  storeBusy: (retry: string) => `The local database was busy, so the last update is not saved yet. Assets tries again at ${retry}.`,
} as const;

// ---- S42 Missing host feature ---------------------------------------------------------------------------------------------------
export const S42 = {
  title: 'Assets cannot run here',
  body: (feature: 'the database' | 'paged ESI reads' | 'the item data pack' | 'large file saving') => `This version of EVE-Cyno lacks ${feature}, which Assets needs. Update EVE-Cyno.`,
} as const;

// ---- SHELL ---------------------------------------------------------------------------------------------------------------
// Bar, tab strip and More menu of board-shell. Tab names are as the board draws them; Ctrl+1 to Ctrl+9 follow this order.
export const SHELL = {
  title: 'Assets',
  scopeAll: 'All characters',
  searchPlaceholder: 'Search items, places, owners',
  searchOpen: 'Search',
  syncNow: 'Sync now',
  exportLabel: 'Export',
  more: 'More',
  tabs: { items: 'Items', tree: 'Tree', worth: 'Worth', history: 'History', orders: 'Orders', jobs: 'Jobs', blueprints: 'Blueprints', wallet: 'Wallet', contracts: 'Contracts', stockpiles: 'Stockpiles' },
  menu: { columns: 'Columns…', data: 'Data and backup…', shortcuts: 'Keyboard shortcuts', shortcutsKey: '?' },
} as const;

// ---- S06 Items ------------------------------------------------------------------------------------------------------------
// Column headers, the count line, the price marks of S24 and the sort texts of board-list. Cell texts (names, places, flags, numbers) are built
// by worker/format-rows.ts from logic/format.ts; the strings the Worker needs are in `cell`. The owner mark texts are S38.ownerNote / ownerHidden.
export const S06 = {
  columns: {
    name: 'Item', quantity: 'Quantity', price: 'Price', value: 'Value', place: 'Place', container: 'Container', owner: 'Owner', volume: 'Volume',
    group: 'Group', category: 'Category', system: 'System', region: 'Region', flag: 'Flag', single: 'Single item', copy: 'Blueprint copy', itemId: 'Item ID',
  },
  /** The text after the bold number of the count: `1,284 items`, `4 of 1,284 items`; then `· 3 selected`. */
  countItems: (n: string) => (n === '1' ? ' item' : ' items'),
  countOf: (total: string) => ` of ${counted(total, 'item')}`,
  countSelected: (k: string) => ` · ${k} selected`,
  /** Marks beside a value (S24): clock icon + `stale`, pencil icon + `custom`, `est.`. */
  marks: { stale: 'stale', custom: 'custom', est: 'est.' },
  /** Cell texts the Worker writes. */
  cell: {
    none: '–', yes: 'Yes', noPrice: 'No price', waiting: 'Waiting for prices',
    /** Appended to the accessible name of a value cell. */
    labelSuffix: { stale: ', stale', custom: ', custom', estimated: ', estimated' },
    unknownPlace: (id: number) => `Unknown place ${id}`,
    unknownType: (id: number) => `Unknown type ${id}`,
    pathSep: ' › ',
  },
  sortKey: (n: number, dir: 'asc' | 'desc') => `, sort key ${n}, ${dir === 'asc' ? 'lowest first' : 'highest first'}`,
  sorted: (column: string, dir: 'asc' | 'desc') => `Sorted by ${column}, ${dir === 'asc' ? 'lowest' : 'highest'} first`,
} as const;

// ---- S14 Loading rows, S15 Busy, S16 Too many rows -------------------------------------------------------------------------
export const S14 = { count: (n: string, m: string) => `Loading items… ${n} of ${m}` } as const;
export const S15 = { filtering: 'Filtering…', sorting: 'Sorting…' } as const;
export const S16 = {
  title: 'Too many items for one view',
  body: (n: string, cap: string) => `This scope holds ${n} items. Assets shows up to ${cap} at once. Choose fewer characters, or start from a place in the tree.`,
  choose: 'Choose characters',
  tree: 'Open tree',
} as const;

// ---- S07 Search, S10 No match ---------------------------------------------------------------------------------------------
// The placeholder without searchOnEnter is SHELL.searchPlaceholder. The count line itself (`<b>4</b> of 1,284 items`) belongs to the grid; the
// announced text is the same sentence without the markup. The filters body follows the 8.2 plural rule (board-list S10 note): `1 filter is on.`.
export const S07 = {
  placeholderEnter: 'Search items, places, owners (press Enter)',
  clear: 'Clear search',
  tooLong: (max: string) => `Search text is too long; shortened to ${max} characters.`,
  announce: (n: string, m: string) => `${n} of ${counted(m, 'item')}`,
  announceAll: (n: string) => counted(n, 'item'),
} as const;
export const S10 = {
  title: 'No items match',
  filters: (n: number, fmt: string) => (n === 1 ? `${fmt} filter is on.` : `${fmt} filters are on.`),
  search: 'The search finds nothing.',
  clearFilters: 'Clear filters',
  clearSearch: 'Clear search',
} as const;

// ---- S12 Details, S13 Columns ---------------------------------------------------------------------------------------------
// The panel of board-list S12: field names, the six price states with their reason lines (no final period), the four buttons. Cell texts come from the Worker.
export const S12 = {
  back: 'Back',
  close: 'Close details',
  fields: {
    type: 'Type', group: 'Group', category: 'Category', quantity: 'Quantity', volume: 'Volume', place: 'Place', container: 'Container', flag: 'Flag', owner: 'Owner',
    single: 'Single item', copy: 'Blueprint copy', price: 'Price', value: 'Value', itemId: 'Item ID', synced: 'Synced',
  },
  no: 'No',
  /** `0.01 m³ each, 924 m³` */
  volume: (each: string, total: string) => `${each} each, ${total}`,
  /** `45 ISK each` */
  priceEach: (price: string) => `${price} ISK each`,
  /** `45 ISK each · Fresh` (the part before the state is the text above; `–` for a missing price) */
  priceState: (price: string, state: string) => `${price} · ${state}`,
  /** The value with its unit; the grid cell has no unit. */
  isk: (value: string) => `${value} ISK`,
  state: { fresh: 'Fresh', stale: 'Stale', estimated: 'Estimated', custom: 'Custom', missing: 'Missing', pending: 'Pending' },
  /** `age` is `fmtAge()`: `12 min`, `7 h`, `just now`. */
  reasonAverage: (age: string | null) => (age === null ? 'ESI average' : age === 'just now' ? 'ESI average, fetched just now' : `ESI average, fetched ${age} ago`),
  reasonAdjusted: 'ESI adjusted price: there is no average for this item',
  reasonCopy: 'Blueprint copy: valued at 0 ISK until you set a price',
  reasonMissing: 'No price: ESI has none for this item',
  reasonCustom: (when: string) => `Your price, set ${when}`,
  reasonPending: 'Waiting for prices',
  syncedFrom: (when: string) => `Data from ${when}`,
  actions: { tree: 'Show in tree', only: 'Only this item', setPrice: 'Set custom price…', copy: 'Copy' },
} as const;

export const S13 = {
  title: 'Columns',
  moveUp: 'Move up',
  moveDown: 'Move down',
  reset: 'Reset to default',
  done: 'Done',
} as const;

// ---- Tree (view/tree.ts, view/chips.ts, view/placename.ts) ---------------------------------------------------------

export const TREE_TEXT = {
  groupBy: 'Group by:',
  groupByLabel: 'Group by',
  place: 'Place',
  owner: 'Owner',
  expandAll: 'Expand all',
  collapseAll: 'Collapse all',
  gridPlace: 'Items by place',
  gridOwner: 'Items by owner',
  showInList: 'Show in list',
  tryAgain: 'Try again',
  tryAgainTitle: 'Ask ESI for this structure again with each character that may see it.',
  namePlace: 'Name this place…',
  /** The tooltip of a structure the characters cannot see; the Worker puts the same text first in `TreeRowOut.title` (worker/tree.ts). */
  noAccessTitle: 'ESI does not tell your characters what this structure is. Name it yourself, or try again later. The number after # is the last four digits of its ID.',
} as const;

export const CHIP_TEXT = {
  container: (label: string) => `Container is ${label}`,
} as const;

export const YOUR_NAME_SUFFIX = ' (your name)';
export const PLACENAME_TEXT = {
  yourName: '(your name)',
  title: 'Name this place',
  close: 'Close',
  name: 'Name',
  system: 'System (optional)',
  note: 'Only you see this name. It stays on this computer, also when you remove characters.',
  remove: 'Remove name',
  cancel: 'Cancel',
  save: 'Save',
  errName: 'Enter a name.',
  errSystem: 'No system with that name.',
} as const;

// ---- LIST page (texts that lived in pages/list-page.ts, pages/worker-client.ts, logic/places.ts, worker/tree.ts and logic/tree.ts) ------------------
/** A row count with the board's grouping (`84,212`): the copy results and the S43 lines. */
const rowsN = (n: number): string => new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(n);
/** The load error block has no board frame (board gap); the copy results are in words of board-data 1.4 (S43): Ctrl+C announces them, the
 * Export menu's Copy selected rows draws them as the export line (view/exportmenu.ts resultLine). */
export const LIST_TEXT = {
  errorTitle: 'Could not read your items',
  errorBody: (code: string) => `Assets could not read the stored items (${code}). Try again; restart EVE-Cyno if it keeps failing.`,
  tryAgain: 'Try again',
  copied: (n: number) => `Copied ${rowsN(n)} ${n === 1 ? 'row' : 'rows'}.`,
  tooManyToCopy: 'Too many rows to copy. Export them as CSV.',
  /** The clipboard refused or is missing (the plugin session refuses permissions, so this is what Ctrl+C says today). */
  copyFailed: 'Could not copy. Export the rows as CSV.',
  /** The details panel's Copy. */
  copiedDetails: 'Copied.',
  copyDetailsFailed: 'Could not copy the details.',
  /** The item of the open details panel left the list (a swap removed it). */
  detailGone: 'The item you were viewing is no longer in your list.',
} as const;

/** Status line text while the page runs the lists itself (S15 note). */
export const FALLBACK_TEXT = 'Lists respond slower here: filtering runs on the page.';

/** Labels the place classifier writes (logic/places.ts); an unknown place is S06.cell.unknownPlace, the suffix of a named one is YOUR_NAME_SUFFIX. */
export const PLACE_TEXT = {
  inSpace: 'In space',
  /** `Unknown structure · <system> · #<last 4 digits of the ID>`: the digits tell two structures of one system apart (a clash is 1 in 10 000) and are never the whole id. */
  noAccess: (id: number, system?: string) => `Unknown structure${system === undefined ? '' : ` \u00b7 ${system}`} \u00b7 #${String(Math.abs(id)).slice(-4).padStart(4, '0')}`,
} as const;

/** Labels and notes the tree Worker writes when it has no name (worker/tree.ts) and the tooltip of a total (logic/tree.ts). */
export const NODE_TEXT = {
  owner: (holder: number) => `Owner ${holder}`,
  flag: (flag: number) => `Flag ${flag}`,
  unknownType: (typeId: number) => `Unknown type ${typeId}`,
  dataFrom: (when: string) => `data from ${when}`,
  /** The title of a corporation's office row in the tree by place. */
  officeOf: (corp: string) => `Office of ${corp}`,
  withoutPrice: (n: string) => `${n} without a price`,
} as const;

// ---- SQ20 Sync report (developer tool) ------------------------------------------------------------------------------------------
export const SQ20 = {
  /** Status line while the command `sync-report` waits for the next gesture in the page (the host needs one to open the save dialog). */
  pending: 'Sync report ready. Press any key or click here to save it.',
} as const;

// ---- Items without a price (view/unpriced.ts) -----------------------------------------------------------------------
export const S23UP = {
  title: 'Items without a price',
  lead: 'ESI has no price for these items. Set a custom price to count them.',
  columns: { item: 'Item', quantity: 'Quantity', holder: 'Holder' },
  more: (n: string) => `and ${n} more`,
  close: 'Close',
} as const;

// ---- S23COV Worth coverage line and notes (logic/coverage.ts) -----------------------------------------------
export const S23COV = {
  /** The first note while corporations are counted. */
  includesCorp: 'Includes corporation assets.',
  pending: 'Partial: prices are still loading',
  /** The line reads as finished, a hung-looking `98 % of items priced` did not. */
  priced: (p: string) => `Pricing done: ${p} % of items have a price`,
  withoutPrice: (n: string) => `${n} without a price`,
  /** The title of the `<n> without a price` button. */
  withoutPriceTip: 'Show the items without a price',
  stale: (n: string) => `${n} stale`,
  copies: (n: string) => `${n} blueprint copies count as 0 ISK. Set a price to count them.`,
  copyOne: '1 blueprint copy counts as 0 ISK. Set a price to count it.',
  plex: 'PLEX in the account vault is not counted: ESI does not report it.',
  contracts: 'Contracts count their items where known, otherwise their asking price. The items of a contract are unknown until they have been read, or when the game no longer lists them; an auction then counts its buyout, or its price when it has none. Only your own outstanding item exchanges and auctions count: contracts assigned to you and contracts in progress do not. Expired contracts still hold their items until you delete them in the game. Contracts issued on behalf of a corporation do not count.',
  partialChars: (i: string, n: string) => `Partial: ${i} of ${counted(n, 'character is', 'characters are')} synced.`,
} as const;

// ---- S23 Worth -----------------------------------------------------------------------------------------------------------
// Header, line toggles, breakdown tabs and table of board-worth. The coverage line and the notes are S23COV (logic/coverage.ts).
export const S23 = {
  total: 'Total',
  /** The total and the table cells carry no unit; the total does. */
  isk: (value: string) => `${value} ISK`,
  /** The tag beside the total while a first sync runs (S04: not every character is synced). */
  partial: 'Partial',
  lines: { items: 'Items', wallet: 'Wallet', sellOrders: 'Sell orders', escrow: 'Buy escrow', contracts: 'Contracts' },
  /** Tooltips of two line toggles. */
  lineTips: { sellOrders: 'Items in your open sell orders, valued like your other items.', escrow: 'ISK held in your open buy orders.' },
  /** The switch of the Worth header (S22): a radio group with no visible label. */
  of: { label: 'Worth of', personal: 'Personal', corp: 'Corporation', both: 'Both' },
  breakdown: 'Breakdown',
  by: { owner: 'By owner', place: 'By place', category: 'By category' },
  /** `items` counts the rows behind the Value: the Items tab's rows plus the items of open sell orders when that line is on. The Items tab counts its rows only, so the two words differ. */
  columns: { name: 'Name', value: 'Value', share: 'Share', items: 'Counted', volume: 'Volume' },
  columnTips: { items: 'Rows counted in Value: the rows of the Items tab, plus the items in your open sell orders when Sell orders is on. The Items tab counts its own rows only.' },
  share: (pct: string) => `${pct} %`,
  customPrices: (n: string) => `Custom prices (${n})`,
  /** The Worth note when the Worker refused the request (the figures stay as they were). The Worth tab has no control that retries (no Try again button; Sync now asks again only when new data arrives), so the text does not tell the user to try again. */
  errorNote: (code: string) => `Worth could not be calculated (${code}). If it keeps failing, restart EVE-Cyno.`,
} as const;

// ---- S24 Price states (the legend under Worth) ----------------------------------------------------------------------------
// The Text column of the spec table. `age` is `fmtAge()`; `when` is a time text (fmtTime). The board shows the legend with a sample value `9.8 M`.
// DIVERGES from the board where the legend has nothing to fill in: no price book yet (`freshNoBook`, `staleNoBook`) and no custom price set yet (`customNone`).
export const S24 = {
  title: 'Price states',
  sample: '9.8 M',
  fresh: (age: string) => (age === 'just now' ? 'ESI average, fetched just now.' : `ESI average, fetched ${age} ago.`),
  freshNoBook: 'ESI average.',
  stale: (when: string, hours: number) => `ESI average from ${when}, older than ${hours} h.`,
  staleNoBook: (hours: number) => `ESI average, older than ${hours} h.`,
  estimated: ['ESI adjusted price: there is no average for this item.', 'Blueprint copy: valued at 0 ISK until you set a price.', 'Asking price of the contract.'],
  missing: 'No price: ESI has none for this item.',
  custom: (when: string) => `Your price, set ${when}.`,
  customNone: 'Your price.',
  pending: 'Waiting for prices.',
} as const;

// ---- S26 Price line -------------------------------------------------------------------------------------------------------
// The fresh and the stale variants are S36.prices / S36.pricesStale (the board-sync status area draws them too). `at` and `retry` are inSentence() texts.
export const S26 = {
  loading: 'Prices: loading ESI average…',
  notAvailable: 'Prices: not available yet. Values show a dash until ESI answers.',
  /** The same with the reason (reasonText), when the price call failed for a reason ESI did not give. `stops`: the job is off for this session. */
  notAvailableWhy: (reason: string, stops: boolean) => `Prices: not available yet. ${reason}. Values show a dash ${stops ? 'until you press Try now or restart EVE-Cyno.' : 'until the next try works.'}`,
  failed: (at: string, retry: string) => `Prices: ESI average from ${at}. The last update failed; trying again at ${retry}.`,
  tryNow: 'Try now',
} as const;

// ---- S40 ESI trouble ------------------------------------------------------------------------------------------------------
export const S40 = {
  notAnswering: (at: string, retry: string) => `ESI is not answering. Showing data from ${at}; trying again at ${retry}.`,
  /** Only calls other than the asset list failed (a wallet, orders ...): ESI still answers the rest. */
  someData: (at: string, retry: string) => `Some data could not be updated. Showing data from ${at}; trying again at ${retry}.`,
  unreachable: (at: string, retry: string) => `Cannot reach ESI. Showing data from ${at}; trying again at ${retry}.`,
  paused: (seconds: number) => `ESI paused Assets after too many errors. Resuming in ${seconds} s.`,
} as const;

// ---- S41 Database ---------------------------------------------------------------------------------------------------------
// `n` and `q` are whole megabytes with commas (fmtInt). The write-failed text is the S39 store-failure text (one sentence on the board).
export const S41 = {
  nearFull: (n: string, q: string) => `Assets uses ${n} MB of its ${q} MB. Older history will need deleting soon.`,
  full: (q: string) => `Assets' database is full (${q} MB). New history is not saved; items stay current while they fit.`,
  dataBackup: 'Data and backup',
  writeFailed: (retry: string) => `Assets could not save the last update. It tries again at ${retry}.`,
  cannotOpen: 'Assets cannot open its database. Syncing is paused until EVE-Cyno is restarted.',
} as const;

// ---- S25 Custom prices (view/customprice.ts, pages/customprice-page.ts) -----------------------------------------------------
// The editor (`Custom price: <type>`) and the list (`Custom prices`). `esiAverage` takes the compact ISK figure (`2.9 k`).
export const S25 = {
  title: (type: string) => `Custom price: ${type}`,
  close: 'Close',
  price: 'Price per item (ISK)',
  appliesTo: 'Applies to:',
  originals: 'Originals',
  copies: 'Copies',
  esiAverage: (isk: string) => `ESI average: ${isk} ISK`,
  esiNone: 'ESI has no price for this item.',
  note: 'Used instead of the ESI price everywhere in Assets. It stays on this computer.',
  remove: 'Remove custom price',
  cancel: 'Cancel',
  save: 'Save',
  errPrice: 'Enter a price of 0 or more.',
  list: {
    title: 'Custom prices',
    item: 'Item', applies: 'Applies to', price: 'Price', set: 'Set',
    edit: 'Edit', remove: 'Remove',
    none: "No custom prices. Set one from an item's details.",
  },
} as const;

// ---- S30 Orders -----------------------------------------------------------------------------------------------------------------
export const S30 = {
  /** The name of the grid (its accessible label). */
  gridLabel: 'Orders',
  viewLabel: 'Show',
  filters: { sell: 'Open sell', buy: 'Open buy', all: 'All open', closed: 'Closed' },
  columns: { item: 'Item', kind: 'Kind', price: 'Price', market: 'Market', remaining: 'Remaining', of: 'Of', place: 'Place', region: 'Region', issued: 'Issued', expires: 'Expires', state: 'State', owner: 'Owner', escrow: 'Escrow' },
  kind: { buy: 'Buy', sell: 'Sell' },
  empty: 'No open orders.',
  /** The empty text under Closed, and the note after the footer. */
  /** No board text (divergence.md). */
  emptyClosed: 'No closed orders.',
  note: 'ESI keeps 90 days of order history; Assets keeps what it has seen.',
  expired: 'expired',
  /** `who` is `2 characters`. */
  notGranted: (who: string) => `Orders are not read for ${who}: not granted.`,
  /** The footer, in three runs around the two amounts (the Worth lines). */
  footSell: 'Sell orders: ',
  footBuy: ' ISK at item value · Buy escrow: ',
  footEnd: ' ISK',
} as const;

// ---- S31 Jobs -------------------------------------------------------------------------------------------------------------------
export const S31 = {
  /** The name of the grid (its accessible label). */
  gridLabel: 'Jobs',
  showFinished: 'Show finished',
  columns: { activity: 'Activity', blueprint: 'Blueprint', product: 'Product', runs: 'Runs', place: 'Place', status: 'Status', ends: 'Ends', owner: 'Owner' },
  status: { active: 'Active', ready: 'Ready', paused: 'Paused', delivered: 'Delivered', cancelled: 'Cancelled', reverted: 'Reverted' },
  /** `when` is a time in the cell basis (a `<time>` follows the text). */
  readySince: 'ready since ',
  empty: 'No industry jobs in the last 90 days.',
  note: 'ESI shows 90 days of jobs; Assets keeps older ones it has seen.',
} as const;

// ---- S48 Fewer hourly points (view/retention-banner.ts, sync/retention-run.ts) --------------------------------------------
// `n` is the count of hourly points with commas (fmtInt); `from` and `to` are the windows in whole days. See board-history S48.
export const S48 = {
  region: 'Value point retention',
  lowered: (from: number, to: number, n: string) =>
    `You lowered "Keep hourly value points for" from ${from} to ${to} days. ${counted(n, 'hourly point')} older than ${to} days will become one point a day. This cannot be undone.`,
  until: (from: number) => `Until you choose, hourly points are kept for ${from} days.`,
  thinNow: 'Thin now',
  notNow: 'Not now',
  thinned: (n: string, to: number) => `Thinned ${counted(n, 'hourly point')}. Hourly points now cover ${to} days.`,
  failed: 'Assets could not thin the value points. It asks again at the next start.',
} as const;

// ---- S32 Wallet -----------------------------------------------------------------------------------------------------------------
export const S32 = {
  /** The heading of the balances table, the name of the sub-tab list and of the panel's tabs. */
  balances: 'Balances',
  tabsLabel: 'Wallet',
  tabs: { journal: 'Journal', transactions: 'Transactions' },
  balanceColumns: { character: 'Character', owner: 'Owner', balance: 'Balance', updated: 'Updated' },
  total: 'All',
  /** The Owner of a corporation wallet division. */
  corpDivision: (corp: string, division: string) => `${corp} · ${division}`,
  journalColumns: { time: 'Time', character: 'Character', type: 'Type', amount: 'Amount', balance: 'Balance', description: 'Description', reason: 'Reason' },
  txnColumns: { time: 'Time', character: 'Character', item: 'Item', quantity: 'Quantity', unitPrice: 'Unit price', total: 'Total', kind: 'Kind', place: 'Place', client: 'Client' },
  empty: 'No wallet entries yet.',
  /** The note, in three runs around the time: `since <time>` (the UTC basis adds ` UTC` after the element, then the end). */
  noteLead: 'ESI keeps 30 days of journal. Assets keeps everything it has read since ',
  /** Transactions sub-tab (the journal text said `journal` under Transactions). */
  noteLeadTxn: 'ESI keeps 30 days of transactions. Assets keeps everything it has read since ',
  noteEnd: '.',
  noteUtc: ' UTC',
} as const;

// ---- S33 Contracts --------------------------------------------------------------------------------------------------------------
export const S33 = {
  /** The name of the grid (its accessible label). */
  gridLabel: 'Contracts',
  viewLabel: 'Show',
  filters: { outstanding: 'Outstanding', finished: 'Finished', all: 'All' },
  columns: {
    type: 'Type', status: 'Status', title: 'Title', issuer: 'Issuer', assignee: 'Assignee', price: 'Price', reward: 'Reward', collateral: 'Collateral', volume: 'Volume',
    issued: 'Issued', expires: 'Expires', from: 'From', to: 'To', owner: 'Owner',
  },
  type: { item_exchange: 'Item exchange', auction: 'Auction', courier: 'Courier', loan: 'Loan', unknown: 'Unknown' },
  expired: 'expired',
  /** The Status of an `outstanding` contract whose expiry has passed (an in-progress one never reads Expired). */
  expiredStatus: 'Expired',
  /** Under the table while an expired outstanding contract is listed: it keeps its items until the issuer deletes it. */
  expiredNote: 'Delete an expired contract in the game to get its items back.',
  /** The hint on the Price of a finished auction: the ESI price is the starting bid; the plugin does not read bids. */
  startingBidNotSale: 'Starting bid, not the sale price',
  /** The title of an auction's Price: the buyout (what Worth counts) and the starting bid. */
  auctionPrice: (buyout: string, bid: string) => `Buyout ${buyout} · starting bid ${bid}`,
  empty: 'No contracts in the last 30 days.',
  note: 'ESI lists contracts of the last 30 days. Assets keeps older ones it has seen.',
} as const;
/** S33 (board-business frames 4.2-4.5 and "Contract detail, gone"): the items of an opened contract. */
export const S33_M2 = {
  loading: 'Loading items…',
  give: 'You give',
  ask: 'You ask for',
  /** `reason` is the worded reason (contracts.ts `noteText`, from `reasonText`: `ESI did not answer in time`, `ESI's answer could not be read`, `EVE-Cyno could not store them` (store error); `ESI error 503` stays); the retry line is for a read that is asked again later. The composed wording is not board text (divergence.md). */
  /** `Items could not be read: <reason>. Trying again later.` Not board text. */
  unreadable: (reason: string) => `Items could not be read: ${reason}. Trying again later.`,
  /** Board frame text (`Contract detail, gone`). */
  gone: 'Items could not be read: ESI no longer lists the items of this contract.',
  /** A 403 on the items (stored note `refused`; the older `ESI error 403` reads the same). */
  refused: 'Items could not be read: ESI refused access to the items of this contract.',
  /** An item whose raw quantity says it is a blueprint copy. */
  copy: 'Blueprint copy',
  /** A loan or an unknown type, a read with no items, or a row that no listed character holds any more. */
  empty: 'This contract has no items to show.',
} as const;

/** S33 Corporation sub-tab (board-business frames `Corporation contracts`, `Corporation contracts, none`, `Corporation contract detail`). See divergence.md for the note and the empty text. */
export const S33_CORP = {
  tabsLabel: 'Contracts',
  /** Board text. */
  tabs: { characters: 'Characters', corporation: 'Corporation' },
  empty: 'No corporation contracts in the last 30 days.',
  /** Replaces the board's copy proposal. */
  note: "These contracts were issued on behalf of a corporation. They are not your characters' own contracts. Worth does not count them.",
} as const;

// ---- S23 Worth: names of the rows that belong to no place or category (`Wallet`, `Buy escrow` and `Contracts` are rows of their own; the key is stable) -----
export const WORTH_NAMES = { wallet: 'Wallet', escrow: 'Buy escrow', contracts: 'Contracts', noCategory: 'No category', noPlace: 'Unknown place' } as const;

// ---- S08 Filter bar, S09 Filter entry -------------------------------------------------------------------------------------
// Chips read `<column> <condition> <value>` (S08); the dialog texts are board-filters S09. The sentences marked "no board text" are design gaps (reported).
export const S08 = {
  group: 'Filter',
  addFilter: '+ Filter',
  addAny: '+ Any of',
  save: 'Save…',
  load: 'Load',
  clear: 'Clear',
  /** The hint on every filter chip; the quick way to take one filter off. */
  removeHint: 'Ctrl+click or press Delete to remove this filter.',
  off: ' (off)',
  anyOf: 'Any of: ',
  /** No board text: the saved filter on the bar, and that it was edited since. */
  savedName: (name: string, modified: boolean) => `Saved filter: ${name}${modified ? ' (modified)' : ''}`,
  or: ' or ',
  anyColumn: 'Any column',
  /** The condition words of the chips; the dialog's condition lists use the same words (S09.ops). */
  oneOf: (n: string, count: number) => `is one of ${n} ${count === 1 ? 'character' : 'characters'}`,
  between: (lo: string, hi: string) => `between ${lo} and ${hi}`,
} as const;
export const S09 = {
  title: 'Filter',
  /** No board text: the line of the Any of dialog; the conditions of that group are OR. */
  anyHelp: 'Show items matching any of these conditions (OR).',
  /** Under Value while the condition is `matches pattern`, and in the title of the chip of such an entry. */
  patternHint: 'A pattern is tested on one column at a time. Two Contains filters on Any column can match in different columns, so they can find more rows.',
  column: 'Column',
  condition: 'Condition',
  value: 'Value',
  from: 'From',
  to: 'To',
  and: 'and',
  remove: 'Remove',
  duplicate: 'Duplicate',
  turnOff: 'Turn off',
  turnOn: 'Turn on',
  cancel: 'Cancel',
  apply: 'Apply',
  errNumber: 'Enter a number.',
  errOwner: 'Pick at least one owner.',
  /** No board text: an empty text value, and a place the list does not know. */
  errValue: 'Enter a value.',
  errValueLong: (max: string) => `The value is too long: ${max} characters at most.`,
  errPlace: 'No place with that name.',
  /** No board text: a `matches pattern` value over PATTERN_MAX_CHARS characters; `max` is the cap, formatted. */
  errTooLong: (max: string) => `This pattern is too long. Use at most ${max} characters.`,
  ops: {
    contains: 'contains', notContains: 'does not contain', is: 'is', isNot: 'is not', matches: 'matches pattern',
    between: 'between', oneOf: 'is one of', placeIn: 'is in', yes: 'is yes', no: 'is no',
  },
} as const;

// ---- S46 Tile and status item (pages/surface-feed.ts) --------------------------------------------------------------------
// Board-shell frames "Tile ..." and "Status item ...". `at` and `since` are sentence times (the basis, ` UTC` in the UTC basis); the singular is used for 1.
export const S46 = {
  worth: (isk: string, p: string | null) => (p === null ? `${isk} ISK` : `${isk} ISK · ${p} % priced`),
  synced: (at: string, n: number) => `Synced ${at} · ${n} ${n === 1 ? 'character' : 'characters'}`,
  reauth: (n: number) => (n === 1 ? '1 needs re-authorising' : `${n} need re-authorising`),
  notAnswering: (since: string) => `ESI not answering since ${since}`,
  item: {
    synced: (at: string) => `Assets: synced ${at}`,
    syncing: (i: number, n: number) => `Assets: syncing ${i} of ${n}`,
    attention: (n: number) => (n === 1 ? 'Assets: 1 needs attention' : `Assets: ${n} need attention`),
    notAnswering: 'Assets: ESI not answering',
    paused: 'Assets: sync paused',
    /** Set when the status feed has nothing left to say after an earlier text (Delete everything, the last character removed, a restore without a sync). Not board text. */
    notSynced: 'Assets: not synced',
  },
  tooltip: (n: number) => (n === 1 ? "Assets keeps 1 character's items on this computer. Click to sync now." : `Assets keeps ${n} characters' items on this computer. Click to sync now.`),
} as const;

// ---- S47 Keyboard shortcuts (view/shortcuts.ts) ----------------------------------------------------------------
/** A run of a cell: plain text, or a key (`kbd.as-kbd`). */
export type KeySeg = string | { kbd: string };
const k = (kbd: string): KeySeg => ({ kbd });
export const S47 = {
  title: 'Keyboard shortcuts',
  close: 'Close',
  columns: ['Key', 'Action'],
  rows: [
    { keys: [k('/'), ' or ', k('Ctrl+F')], action: ['Focus search'] },
    { keys: [k('Esc')], action: ['Close a dialog, a menu or the detail panel; else clear search; focus back to the grid'] },
    { keys: ['Arrows, ', k('Home'), ', ', k('End'), ', ', k('PgUp'), ', ', k('PgDn')], action: ['Move the active cell; ', k('Ctrl+Home'), ' and ', k('Ctrl+End'), ' go to the first and last row'] },
    { keys: [k('Space'), '; ', k('Shift+Arrow')], action: ['Select a row; extend the selection'] },
    { keys: [k('Ctrl+A'), ', ', k('Ctrl+C')], action: ['Select all rows in the filter; copy the selection as tab-separated text'] },
    { keys: [k('Enter')], action: ['List: open details. Tree: open or close the node'] },
    { keys: [k('Shift+Enter')], action: ['Tree: show this folder in the list'] },
    { keys: [k('Right'), ' / ', k('Left')], action: ['Tree: open / close the node or move to the parent; ', k('*'), ' opens all children'] },
    { keys: [k('F2')], action: ["Edit the focused row's custom price or stockpile target"] },
    { keys: [k('Ctrl+1'), ' to ', k('Ctrl+9')], action: ['Switch tab, in strip order'] },
    { keys: [k('Ctrl+E')], action: ['Open the Export menu'] },
    { keys: [k('?')], action: ['Keyboard shortcuts'] },
  ],
  note: 'No global hotkeys.',
} as const satisfies { rows: ReadonlyArray<{ keys: readonly KeySeg[]; action: readonly KeySeg[] }> } & Record<string, unknown>;

/** S11 Saved filters (board-filters S11): the Load menu, the save dialog (also the rename dialog), the replace and delete questions. */
export const S11 = {
  saveTitle: 'Save filter',
  name: 'Name',
  help: (tab: string) => `Saved on this computer for the ${tab} tab. If it names characters you later remove, they are dropped from it. Conditions on a container are not saved.`,
  save: 'Save',
  cancel: 'Cancel',
  errName: 'Enter a name.',
  exists: (name: string) => `A filter named "${name}" exists. Replace it?`,
  replace: 'Replace',
  menu: 'Saved filters',
  /** The suffix of an entry whose characters were removed; the board shows the plural only. */
  removed: (n: number) => ` (${n} ${n === 1 ? 'character' : 'characters'} removed)`,
  hint: 'Ctrl+Enter or Ctrl+click adds it to the current filter.',
  rename: 'Rename',
  delete: 'Delete',
  renameOf: (name: string) => `Rename ${name}`,
  deleteOf: (name: string) => `Delete ${name}`,
  confirmDelete: (name: string) => `Delete the filter "${name}"?`,
  empty: 'No saved filters yet.',
} as const;

// ---- S44 Data and backup (view/datadialog.ts, pages/data-page.ts; board-data) ------------------------
// The host asks before it replaces the database (`Replace the Assets database with this backup?`), so the restore confirm of frame 2.4
// is not shipped; its API cannot tell the three restore errors of frame 2.3 apart, so every restore failure reads `failed` (the Unreadable strip).
// GAP: the board draws no failure text for Back up and the two deletes; `backup.failed`, `deleteOwn.failed` and `deleteAll.failed` are the port's
// (docs/open_design_sync/divergence.md).
/** The Fenris Creations disclaimer, byte for byte as on the host About page (required on every public deployment). */
export const LEGAL = {
  fenris: 'EVE Online and all related materials are the property of Fenris Creations. EVE-Cyno is not affiliated with Fenris Creations.',
} as const;
export const S44 = {
  title: 'Data and backup',
  close: 'Close',
  /** `n` and `q` are formatted MB (fmtInt). */
  usage: (n: string, q: string) => `Assets uses ${n} MB of ${q} MB on this computer.`,
  cancel: 'Cancel',
  credits: 'Item data: EVE Static Data Export by Fenris Creations. Assets, prices and names: ESI.',
  backup: {
    title: 'Back up',
    text: "Saves everything Assets keeps, your characters' data included, to a file you choose. Keep it private.",
    button: 'Back up…',
    done: 'Backup saved.',
    failed: 'The backup could not be saved.',
  },
  restore: {
    title: 'Restore',
    text: "Replaces all of Assets' data with a backup. Data of characters no longer in EVE-Cyno is left out.",
    button: 'Restore…',
    done: 'Restored.',
    failed: 'The backup could not be read.',
  },
  deleteOwn: {
    title: 'Delete my own data',
    text: 'Deletes your saved filters, scopes, custom prices, place names, stockpiles, watched stations and layouts, and resets the price basis and hub, the outbid marks and the reprocessing yield. Character data stays.',
    button: 'Delete my own data',
    confirm: 'Delete your own data in Assets?',
    ok: 'Delete',
    failed: 'The data could not be deleted. Nothing was changed.',
  },
  deleteAll: {
    title: 'Delete everything',
    text: 'Deletes all data Assets keeps. Characters sync again from the start.',
    button: 'Delete everything',
    confirm: 'Delete everything in Assets?',
    ok: 'Delete everything',
    failed: 'The data could not be deleted. Nothing was changed.',
  },
  // The sharing board (design/board-m3-sharing-2026-12-04.html): one line per switch, `<b>Label: on|off.</b> text`.
  share: {
    title: 'Other plugins',
    lead: 'Plugins you allowed in Settings > Privacy can ask Assets for what is on below. Industry can ask for more than totals.',
    leadOff: 'Assets shares nothing with other plugins now. Plugins you allowed in Settings > Privacy get no answer from it.',
    lines: {
      owned: { label: 'Totals', text: 'Other plugins see how many of each item your characters own and what it is worth, never where it is.' },
      stock: { label: 'Stock at places', text: 'Industry can see item quantities at every place. It asks only for the places you tick in its wizard. With AI Chat it shares only the plan: project names and revisions, step names, plan targets, plan totals worked out as if nothing were in stock and without the system cost index, build or supply for each step and who made each choice (you, the default or Assist), the ME and TE the plan uses (plan input), the per-run material and time factors with their structure and rig terms, the facility kind (structure or NPC), stage and job progress counts, finish hours, how many proposals are pending, and how many steps an Assist run places and how many whole hours sooner or later it finishes. It never shares the items or quantities you hold, which blueprints you own, job rows, characters, locations, skills or slots.' },
      industry: { label: 'Blueprints and jobs', text: 'Industry sees your blueprints (ME, TE, runs) and your industry jobs, so it can tick off steps. With AI Chat it shares only the plan: project names and revisions, step names, plan targets, plan totals worked out as if nothing were in stock and without the system cost index, build or supply for each step and who made each choice (you, the default or Assist), the ME and TE the plan uses (plan input), the per-run material and time factors with their structure and rig terms, the facility kind (structure or NPC), stage and job progress counts, finish hours, how many proposals are pending, and how many steps an Assist run places and how many whole hours sooner or later it finishes. It never shares the items or quantities you hold, which blueprints you own, job rows, characters, locations, skills or slots.' },
      corp: { label: 'Corporation data', text: "Industry also sees your corporation's hangars, blueprints and jobs. Assets reads them with your roles: Director for hangars and blueprints, Factory Manager for jobs. It stays off until you turn it on yourself. With AI Chat it shares no corporation data beyond the job progress counts and the Assist finish change, which may include corporation jobs." },
    },
    each: 'Each switch is separate. Turn any of them on or off at any time in Settings > Plugins > Assets.',
  },
} as const;

// ---- S43 Export (view/exportmenu.ts, pages/export.ts; board-data 1.1-1.4) ---------------------------------------------------
export type ExportReason = 'disk' | 'write' | 'size';
export const S43 = {
  menuLabel: 'Export',
  thisView: 'This view as CSV…',
  selectedRows: 'Selected rows as CSV…',
  copyRows: 'Copy selected rows',
  copyKey: 'Ctrl+C',
  cancel: 'Cancel',
  saving: (n: number, m: number) => `Saving ${rowsN(n)} of ${counted(rowsN(m), 'row')}…`,
  saved: (n: number) => `Saved ${rowsN(n)} ${n === 1 ? 'row' : 'rows'}.`,
  cancelled: 'Export cancelled. No file was written.',
  failed: (reason: ExportReason) => `Export failed: ${S43.reasons[reason]}. No file was written.`,
  reasons: { disk: 'the disk is full', write: 'the file could not be written', size: 'it is larger than 512 MB' } as Record<ExportReason, string>,
};

// ---- S20 Scope menu, S21 Choose characters (view/scope.ts, pages/scope-state.ts; board-scope S20, S21) ---------------------
// `characters(1)` and the fallback name of a custom scope of one character are the port's (the board draws only the plural): see divergence.md.
export const S20 = {
  menu: 'Show items of',
  all: 'All characters',
  groups: 'Groups',
  characters: 'Characters',
  saved: 'Saved',
  choose: 'Choose…',
  group: (name: string) => `Group: ${name}`,
  groupItem: (name: string, n: number) => `${name} (${n})`,
  count: (n: number) => (n === 1 ? '1 character' : `${n} characters`),
  reauth: ' · needs re-authorising',
  unsynced: ' · not synced yet',
  removed: (n: number) => ` (${n} removed)`,
  fallback: (name: string) => `The scope "${name}" has no characters left; showing all characters.`,
} as const;

/**
 * S22 Corporations (board-scope S22 frames 1 to 4, board-m3-corp). `help` ends `Settings > Characters.`; `allow` is the
 * action of the declined state.
 */
export const S22 = {
  all: 'All characters and corporations',
  corporations: 'Corporations',
  corp: (name: string) => `Corp: ${name}`,
  readBy: (who: string) => ` · read by ${who}`,
  needsDirector: ' · needs a character with the Director role',
  off: ' · corporation data is off for its characters',
  help: 'Turn on corporation data for one of its characters in Settings > Characters.',
  gone: (when: string) => ` · no longer readable, data from ${when}`,
  clear: 'Clear its data',
  readWith: 'Read with',
  allow: 'Allow corporation data',
  confirm: (corp: string) => `Clear the data of ${corp}?`,
  confirmLine: (when: string) => `Its assets, orders, jobs and wallets, read until ${when}, are deleted from this computer.`,
  clearData: 'Clear data',
  failover: (corp: string, now: string, old: string) => `${corp} is now read by ${now}: ${old} lost the role.`,
} as const;

export const S21 = {
  title: 'Choose characters',
  close: 'Close',
  selectAll: 'Select all',
  selectNone: 'Select none',
  show: 'Show',
  saveAs: 'Save as…',
  cancel: 'Cancel',
  name: 'Name this scope',
  save: 'Save',
  deleteScope: 'Delete scope',
  confirmDelete: (name: string) => `Delete the scope "${name}"?`,
  delete: 'Delete',
  errPick: 'Pick at least one character.',
  errName: 'Enter a name.',
  exists: (name: string) => `A scope named "${name}" exists. Replace it?`,
  replace: 'Replace',
} as const;

// ---- S27 History (view/history.ts; board-history) ---------------------------------------------------------------------------
// A point's tooltip is `<time> · <isk> ISK · <p> % priced`; a daily point reads `<date> (UTC day) · ...` (UTC days). `<isk>` is fmtIsk, `<p>` the coverage.
export const S27 = {
  title: 'Value over time',
  rangeLabel: 'Range',
  ranges: { '7d': '7 days', '30d': '30 days', '90d': '90 days', '1y': '1 year', all: 'All' },
  toTable: 'Show as table',
  toChart: 'Show as chart',
  columns: { time: 'Time', total: 'Total', items: 'Items', wallet: 'Wallet', sellOrders: 'Sell orders', escrow: 'Buy escrow', contracts: 'Contracts', priced: 'Priced' },
  tip: (time: string, isk: string, priced: string | null) => `${time} · ${isk} ISK${priced === null ? '' : ` · ${priced} % priced`}`,
  /** The label of a daily point; `date` is dayLabel() (the UTC date). */
  utcDay: (date: string) => `${date} (UTC day)`,
  /** The singular (`Partial: 1 character …`) is a derived variant, not board text (divergence.md). */
  partialHour: (n: string, one: boolean) => `Partial: ${n} ${one ? 'character' : 'characters'} had no update in this hour.`,
  /** See divergence.md. */
  partialDay: (n: string, one: boolean) => `Partial: ${n} ${one ? 'character' : 'characters'} had no update on this UTC day.`,
  partialTag: 'Partial',
  priced: (p: string) => `${p} %`,
  notes: {
    now: "Shows the characters in EVE-Cyno now. A removed character's history is deleted with it.",
    prices: 'Each point uses the prices of its own time.',
    older: (days: string) => `Older than ${days} days: one point a day.`,
    /** Shown whatever basis is picked. */
    basis: 'Value history uses the ESI average, whatever price basis you pick.',
  },
} as const;

// ---- S28 Too short ------------------------------------------------------------------------------------------------------------------------
export const S28 = {
  title: 'Not enough history yet',
  /** `time` is a time in a sentence (inSentence). */
  body: (time: string) => `Assets adds a point after each asset update, about once an hour. The first point is from ${time}.`,
  /** Derived variant (no time to name). */
  bodyNoTime: 'Assets adds a point after each asset update, about once an hour.',
} as const;

// ---- S35 Ship (view/details.ts; board-business frames 6.1-6.4) ---------------------------------------------------------------------------
// The heading of the fit in the details of an assembled ship. The section titles are SHIP_SECTIONS of logic/shipview.ts. `n` is a whole number (fmtInt).
export const S35 = {
  /** `Fitted: 15 modules · ` (the figure and ` ISK` follow). */
  /** The singular is a derived variant, not board text. */
  fitted: (n: string, one: boolean) => `Fitted: ${n} ${one ? 'module' : 'modules'} · `,
  unit: ' ISK',
  /** The second line of the figure's tooltip, when some fitted modules have no price. */
  unpriced: (n: string, one: boolean) => `${n} ${one ? 'module' : 'modules'} without a price`,
} as const;

// ---- S29 Prune (view/prune-banner.ts) --------------------------------------------------------------------------------------
// `n` and `q` are whole megabytes with commas (fmtInt). The board says `Deleted <n> old rows.`; the added `from before <date>`
// clause and the singular `row` differ from it (divergence.md). The size is named only when the measured size really fell (never a freed amount that was not measured).
export const S29 = {
  uses: (n: string, q: string) => `Assets uses ${n} MB of its ${q} MB.`,
  label: 'Delete history older than',
  choices: { '1y': '1 year', '6m': '6 months', '3m': '3 months' },
  help: 'This deletes old wallet journal, transactions, closed orders, finished jobs and contracts. Value points stay.',
  delete: 'Delete',
  notNow: 'Not now',
  close: 'Close',
  /** `rows` with commas; `before` is the cutoff as a date in the time basis. */
  deleted: (rows: string, one: boolean, before: string) => `Deleted ${rows} old ${one ? 'row' : 'rows'} from before ${before}.`,
  /** Appended to `deleted` only when `db.usage()` measured a smaller size after the delete. */
  now: (n: string) => `Assets now uses ${n} MB.`,
  /** See divergence.md. */
  failed: 'Assets could not delete old history. It asks again at the next start.',
} as const;

// ---- S34 Stockpiles (view/stockpiles.ts, pages/stockpiles-page.ts; board-business frames 5.1-5.5 and more) -------------------------------
// The editor and its errors are in the section below. `Add item` is drawn; its dialog is below too.
// Not board text (see divergence.md): `noItems`, `sum.allCharacters`, `sum.alsoNone`, `copied` for one line.
// Also not board text (see divergence.md): `addItem`, `edit`, `sum.allPlaces`, `sum.removed`, `copyDisabled`, `targetError`, `noCharacters` (the last with changed wording).
export const S34 = {
  list: 'Stockpiles',
  newStockpile: '+ New stockpile',
  /** Not board text. */
  addItem: '+ Add item',
  copyList: 'Copy shopping list',
  exportCsv: 'Export CSV',
  /** Not board text. */
  edit: 'Edit stockpile',
  del: 'Delete stockpile',
  columns: { item: 'Item', target: 'Target', have: 'Have', missing: 'Missing', state: 'State' },
  states: { below: 'Below target', near: 'Near target', at: 'At target' },
  sum: {
    /** `allPlaces` and `removed` are not board text; neither are `allCharacters` and `alsoNone`. */
    places: 'Places: ', allPlaces: 'All places', characters: 'Characters: ', allCharacters: 'All', removed: (m: number) => ` (${m} removed)`,
    multiplier: 'Multiplier: ', near: 'Near target from: ', nearValue: (n: number) => `${n} %`, also: 'Also count: ', alsoNone: 'none',
    alsoChoices: { jobs: 'Items in industry jobs', sell: 'Items in my sell orders', buy: 'Items on my buy orders' },
  },
  empty: 'No stockpiles yet. A stockpile says how many of each item you want in a place.',
  noItems: 'This stockpile has no items yet.',
  /** Not board text. */
  copyDisabled: 'Nothing is missing.',
  copied: (n: number) => `Shopping list copied: ${n} ${n === 1 ? 'line' : 'lines'}.`,
  targetLabel: (name: string) => `Target for ${name}`,
  /** Not board text: the fifth of the editor messages, in the status line. */
  targetError: 'Enter a target of 0 or more.',
  confirm: (name: string) => `Delete the stockpile "${name}"?`,
  confirmOk: 'Delete',
  /** The one-time status line when every character a stockpile was limited to is gone (the S20 pattern). Not board text. */
  noCharacters: (name: string) => `The stockpile "${name}" has no characters left. It now counts all characters.`,
} as const;

// ---- S08 and S09 on the business tabs (board-filters frames; appended) ------------------------------------------------
/** The date conditions of the entry dialog and the chips (board-filters S09 date frames), the date help and the count line. */
export const S09_BIZ = {
  ops: { before: 'before', after: 'after', lastDays: 'in the last … days', lastHours: 'in the last … hours' },
  errDate: 'Enter a date.',
  helpLocal: 'In local time',
  helpUtc: 'In UTC (EVE time)',
  chip: {
    before: (date: string) => `before ${date}`,
    after: (date: string) => `after ${date}`,
    lastDays: (n: string, count: number) => (count === 1 ? 'in the last day' : `in the last ${n} days`),
    lastHours: (n: string, count: number) => (count === 1 ? 'in the last hour' : `in the last ${n} hours`),
    /** The chip's tooltip, in the cell basis: what the condition takes. `after 2026-11-09 = from 2026-11-10 00:00`; `before 2026-11-09 = up to 2026-11-08 23:59`. */
    afterTip: (date: string, from: string) => `after ${date} = from ${from}`,
    beforeTip: (date: string, until: string) => `before ${date} = up to ${until}`,
  },
  /** The noun after `<n> of <m>`, singular and plural, per view. */
  noun: { orders: ['order', 'orders'], jobs: ['job', 'jobs'], journal: ['entry', 'entries'], transactions: ['transaction', 'transactions'], blueprints: ['blueprint', 'blueprints'] },
} as const;

// ---- S34 the stockpile editor and adding items (board-business 5.3 and the frames `Edit stockpile`, `Places picker`, `Empty Places`, `Editor errors`, `Name taken`) ------
// Not board text (the board's S34 note lists them as proposals; the board has the frames): `Edit stockpile`, `Leave empty to count every place.`,
// the four editor errors held here (`errName`, `exists`, `errMultiplier`, `errNear`; the fifth, `S34.targetError`, is in S34) and `, already added`. Also not board text: the add-item set (`add`), `saveFailed`, `added`, `menuAdd`, `menuLabel`
// and `add.noStockpiles` (it names `+ New stockpile`, which is the label of S34's button, byte for byte). `Pick at least one character.` is S21.errPick, said again.
export const S34_ED = {
  titleNew: 'New stockpile',
  titleEdit: 'Edit stockpile',
  close: 'Close',
  name: 'Name',
  places: 'Places',
  placesHelp: 'Leave empty to count every place.',
  placeInput: 'Add a place, system or region',
  removePlace: (name: string) => `Remove ${name}`,
  placesMatching: (q: string) => `Places matching ${q}`,
  kind: { place: 'place', system: 'system', region: 'region' },
  alreadyAdded: (kind: string) => `${kind}, already added`,
  characters: 'Characters',
  selectAll: 'Select all',
  selectNone: 'Select none',
  multiplier: 'Multiplier',
  near: 'Near target from (%)',
  also: 'Also count',
  cancel: 'Cancel',
  save: 'Save',
  errName: 'Enter a name.',
  exists: (name: string) => `A stockpile named "${name}" already exists.`,
  errMultiplier: 'Enter a multiplier above 0.',
  errNear: 'Enter a percentage from 1 to 100.',
  /** The write failed (the dialog stays open, nothing changed). */
  saveFailed: 'The stockpile could not be saved.',
  /** The give-up of an opening whose reads never settled (editor and add-item dialog); nothing was opened or saved. */
  openFailed: 'The stockpile editor could not be opened. Try again.',
  /** The add-item dialog (no board frame). */
  add: {
    title: 'Add item',
    titleFor: 'Add to stockpile',
    item: 'Item',
    itemInput: 'Search items',
    itemsMatching: (q: string) => `Items matching ${q}`,
    stockpile: 'Stockpile',
    target: 'Target',
    submit: 'Add',
    errItem: 'Pick an item.',
    noStockpiles: 'There is no stockpile yet. Create one with + New stockpile.',
    failed: 'The item could not be added.',
  },
  /** The status line after an add, and the entry of the Items row menu. */
  added: (item: string, stockpile: string) => `Added ${item} to the stockpile "${stockpile}".`,
  menuAdd: 'Add to stockpile…',
  menuLabel: 'Item actions',
} as const;

// ---- Prices: S49 Basis menu and hub picker, S50 hub line, S51 hub price states (board-m4-prices-2026-11-14) -----------------------
// Texts are the board's, character for character. `Hub` is the display name of a hub (Jita, Amarr, ...), `side` is `sell` or `buy`, `age` is `fmtAge()`
// (`12 min`, `7 h`, `just now`) and `when` an inSentence() text.
export const S49 = {
  group: 'Price basis',
  basis: 'Basis',
  hub: 'Hub',
  /** The three bases in menu order, each with its one-line description (proposed on the board). */
  options: {
    esi_average: { name: 'ESI average', hint: 'Average of what the game reports. Not a sell price.' },
    hub_sell: { name: 'Hub best sell', hint: 'The lowest sell order at the hub.' },
    hub_buy: { name: 'Hub best buy', hint: 'The highest buy order at the hub.' },
  },
  hubs: { jita: 'Jita', amarr: 'Amarr', dodixie: 'Dodixie', rens: 'Rens', hek: 'Hek' },
  /** The age under a hub of the Hub menu: `12 min old`. */
  hubAge: (age: string) => (age === 'just now' ? 'updated just now' : `${age} old`),
} as const;

export const S50 = {
  /** `Prices: loading Jita best sell… Showing the ESI average meanwhile.` */
  loading: (hub: string, side: string) => `Prices: loading ${hub} best ${side}… Showing the ESI average meanwhile.`,
  fresh: (hub: string, side: string, age: string) => (age === 'just now' ? `Prices: ${hub} best ${side}, updated just now.` : `Prices: ${hub} best ${side}, ${age} old.`),
  stale: (hub: string, side: string, when: string) => `Prices: ${hub} best ${side} from ${when}, stale.`,
  failed: (hub: string, side: string, when: string, retry: string) => `Prices: ${hub} best ${side} from ${when}. The last update failed; trying again at ${retry}.`,
  /** No table is held (production today: the host has no hub pack yet). */
  none: 'Prices: hub prices are not available yet. Showing the ESI average meanwhile.',
  about: 'About these prices',
  refresh: 'Refresh',
  /** The two refusals of Refresh: a plain line in place of the hub line. */
  upToDate: (when: string) => `Hub prices are up to date. The next table is ready at ${when}.`,
  retryLater: (when: string) => `Hub prices could not be refreshed just now. Try again at ${when}.`,
  help: 'Hub prices come from data.eve-cyno.dev as one table that is the same for every user. Nothing about your items is sent.',
} as const;

export const S51 = {
  /** The tooltip and legend texts (with a final period); the details panel uses the same texts without it (`noStop`). */
  fresh: (hub: string, side: string, age: string) => (age === 'just now' ? `${hub} best ${side}, updated just now.` : `${hub} best ${side}, ${age} old.`),
  stale: (hub: string, side: string, when: string, hours: number) => `${hub} best ${side} from ${when}, older than ${hours} h.`,
  /** The Stale legend row while the hub table is not that old (the S24 `staleNoBook` pattern). */
  staleNone: (hub: string, side: string, hours: number) => `${hub} best ${side}, older than ${hours} h.`,
  fallbackAverage: (hub: string, side: string) => `No ${side} orders at ${hub}: ESI average used.`,
  fallbackAdjusted: (hub: string, side: string) => `No ${side} orders at ${hub}: ESI adjusted price used.`,
  missing: (hub: string) => `No price: no ${hub} orders and no ESI average.`,
  /** The details row. */
  market: 'Market',
  units: (hub: string, forSale: string, wanted: string, one: boolean) => `${hub}: ${forSale} ${one ? 'unit' : 'units'} for sale, ${wanted} wanted.`,
  noOrders: (hub: string) => `No ${hub} orders.`,
} as const;

/** Outbid marks: the tooltip texts of the two states without a price comparison. */
export const OUTBID_TEXT = {
  pending: 'Not read yet: first read after the next orders sync.',
  newerThanBook: 'Your order is newer than the book.',
  /** The dash of an order at a structure that refused every character that may see it (also the state line of its row in the Stations dialog). */
  noMarketAccess: 'No market access at this structure.',
} as const;

// ---- Blueprints: the tab, S55 corporation states, S56 blueprint details (board-m4-blueprints-2026-11-14) -----------------------
export const S55 = {
  /** The name of the grid and of the panel. */
  gridLabel: 'Blueprints',
  columns: { name: 'Name', kind: 'Kind', me: 'ME', te: 'TE', runs: 'Runs', owner: 'Owner', place: 'Place', value: 'Value' },
  kind: { original: 'Original', copy: 'Copy', stack: (n: string) => `${n} originals` },
  empty: 'No blueprints.',
  emptyFirst: 'No blueprints yet. Rows appear as each character finishes.',
  /** The footer: `Value: <amount> ISK at the price basis`. */
  footLead: 'Value: ',
  footEnd: ' ISK at the price basis',
  note: 'Copies count as 0 ISK. Originals use the price basis shown above.',
  /** The value cell of a copy: the accessible name and the tooltip. */
  copyLabel: 'About 0 ISK, estimated',
  copyTitle: '0 ISK. Blueprint copy: valued at 0 ISK until you set a price.',
  /** `who` is `2 corporations`. */
  notRead: (who: string) => `Blueprints are not read for ${who}.`,
  corpListLabel: 'Corporations without blueprints',
  noRole: 'No role',
  noRoleTitle: 'The reader of this corporation has no role that lets ESI return its blueprints.',
  noPermission: 'No permission',
  noPermissionTitle: (reader: string) => `Corporation blueprints are not allowed yet for ${reader}, who reads for this corporation. Turn it on for that character.`,
  turnOn: 'Turn on',
  /** The banner of a list that was not read completely for `n` of `total` characters. */
  partly: (n: number, total: number) => `Blueprints are partly synced: ${n} of ${counted(total, 'character')} could not be read completely. The list shows what was read.`,
} as const;
export const S56 = {
  /** `who` is `3 characters` (`1 character` takes the singular verb). */
  banner: (n: number, who: string) => `${who} ${n === 1 ? 'shows' : 'show'} no ME, TE or runs.`,
  allow: 'Allow blueprint details',
  /** One item per character: `Aster Quill…`. */
  item: (name: string) => `${name}\u2026`,
  dashTitle: 'No ME, TE or runs: blueprint details are not allowed for this character. Allow them in Characters.',
} as const;

// ---- Orders: S52 outbid marks and the Stations dialog (board-m4-orders-2026-11-14) ----------------------------
// Texts are the board's, character for character. Station tooltips name the station by the part of its name before ` - ` (`Udoven VII`).
export const S52 = {
  /** The switch: its label, its group name, its two buttons, and the button that opens the dialog. */
  switchLabel: 'Outbid marks',
  switchOff: 'Off',
  switchOn: 'On',
  stations: 'Stations…',
  /** The offer under the view bar while the marks are off. */
  offBanner: 'Outbid marks are off.',
  turnOn: 'Turn on outbid marks',
  whatDoes: 'What does this do?',
  helpLabel: 'Outbid marks',
  help: 'Marks compare your price with the best other order at each station you add. The market of a station is read from ESI on this computer. Nothing about your orders is sent to EVE-Cyno.',
  /** The notice under the view bar while the marks are on and no station is added. */
  noStations: 'No stations added. Add a station to see marks for your orders there.',
  /** The footer note under Open sell, Open buy and All open: marks off, on, on without a station. */
  noteOff: 'Outbid marks are off. Turn them on to see Best, Tied and Outbid.',
  noteOn: 'Best, Tied and Outbid compare your price with the best order that is not yours at a station you added. – means no mark: hover it for the reason. Orders anywhere else have no mark.',
  noteNone: 'Best, Tied and Outbid compare your price with the best order that is not yours at a station you added; none is added yet, so no cell has a mark.',
  marks: { best: 'Best', tied: 'Tied', outbid: 'Outbid' },
  /** `Lowest other sell at Udoven VII: 489,950 ISK, book 9 min old. Your price 489,900 ISK.` `book` is `bookAge()`, the ISK figures are fmtIskFull. */
  tip: (side: 'sell' | 'buy', place: string, other: string, book: string, yours: string) => `${side === 'sell' ? 'Lowest' : 'Highest'} other ${side} at ${place}: ${other}, ${book}. Your price ${yours}.`,
  /** The age of a book: `book 9 min old`, as the hub age of S49. */
  bookAge: (age: string) => (age === 'just now' ? 'book updated just now' : `book ${age} old`),
  /** The line of the dash mark while a station-book cycle stopped (meta `station_book_stop`); `reason` is reasonText(). Board text (tooltip and the state line of every added station in the Stations dialog). */
  stopped: (reason: string) => `Station book: ${reason}.`,
  dialog: {
    title: 'Stations',
    close: 'Close',
    help: 'Marks show for the stations you add. Each station adds market reads from ESI on this computer, after each orders sync.',
    empty: 'No stations added. Add a station to see marks for your orders there.',
    yours: 'Your stations',
    yoursCount: (n: number) => `Your stations · ${n}`,
    add: 'Add station',
    placeholder: 'Search NPC stations',
    where: 'Where your orders are',
    remove: 'Remove',
    addButton: 'Add',
    done: 'Done',
    /** `Udoven · Example Expanse`, and `Hesk · Example Expanse · 3 orders` in the second list. */
    orders: (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'order' : 'orders'}`,
    /** The state under a station: a book as old as `age` (S49 hubAge words), or no book yet. */
    book: (age: string) => `Book ${age}`,
    notRead: 'Not read yet: first read after the next orders sync',
    /** The second line of a structure: `Kessra · Sample Region · structure`. */
    structure: 'structure',
    /** The state of a structure no character can read yet and one that refused every character. */
    needsStructureMarkets: 'Needs structure markets: no character has it on.',
    noAccess: 'No market access at this structure.',
    /** A character reads it, the book is not held yet. */
    structureOn: (name: string) => `Structure markets is on for ${name}: first read after the next orders sync`,
    /** The ask, `<place><askLead>` then the bold `structure markets` then `<askTail>`: `<place> is a structure. To read its market, turn on **structure markets** for a character that can dock there. A and B have orders there.` */
    askLead: ' is a structure. To read its market, turn on ',
    askBold: 'structure markets',
    askTail: (who: string, n: number) => ` for a character that can dock there. ${who} ${n === 1 ? 'has' : 'have'} orders there.`,
    turnOnFor: (name: string) => `Turn on for ${name}…`,
    notNow: 'Not now',
  },
} as const;

// ---- Reprocessing: S53 panel and S54 yield dialog (board-m4-reprocess-2026-11-14) ------------------------------------------
// Texts are the board's, character for character. The singular of a count line is the board's own pattern with one (`1 item is below one batch.` is drawn; the other
// two singulars follow it, and the board's note lists all three). The reason of a type with no materials is `Has no materials`, or `Has no materials: it is a material itself`
// for a type that other types reprocess into (a mineral; TypesPack.isMaterial).
export const S53 = {
  /** The toolbar button and the panel's names. */
  button: 'Reprocess…',
  title: 'Reprocessing',
  close: 'Close reprocessing',
  back: 'Back',
  /** The subtitle under the title: the Items selection, or a Tree node with everything inside it. */
  subtitleItems: (n: string, one: boolean) => `${n} selected ${one ? 'item' : 'items'}`,
  subtitleNode: (name: string, n: string, one: boolean) => `${name} · everything inside, ${n} ${one ? 'item' : 'items'}`,
  table: { label: 'Materials', material: 'Material', quantity: 'Quantity', unitPrice: 'Unit price', value: 'Value' },
  /** `Materials worth <b>2.5 M ISK</b> · items worth <b>3.7 M ISK</b>`: the two texts around the bold figures. */
  total: { materials: 'Materials worth ', items: ' · items worth ' },
  /** The coverage line (7.4, cumulative): `4 of 5 materials priced`, then ` · 1 without a price`, ` · 1 stale` and ` · 1 estimated`, each while its count is above 0. */
  priced: (p: string, n: string) => `${p} of ${counted(n, 'material')} priced`,
  estimated: (n: string) => `${n} estimated`,
  noMaterials: (n: string, one: boolean) => `${n} ${one ? 'item cannot' : 'items cannot'} be reprocessed.`,
  belowBatch: (n: string, one: boolean) => `${n} ${one ? 'item is' : 'items are'} below one batch.`,
  show: 'Show which',
  hide: 'Hide',
  reasonNone: 'Has no materials',
  reasonMaterial: 'Has no materials: it is a material itself',
  reasonBatch: (stock: string, portion: string) => `${stock} in stock, one batch is ${portion}`,
  empty: { title: 'Nothing to reprocess', text: 'None of the selected items can be reprocessed, or each is below one batch. Select ore, gas, ships or modules.' },
  yieldLine: (ore: string, gas: string, other: string, tax: string) => `Yield used: ore ${ore} %, gas ${gas} %, everything else ${other} %, tax ${tax} %.`,
  bestCase: ' Best-case defaults.',
  change: 'Change…',
} as const;

export const S54 = {
  title: 'Reprocessing yield',
  close: 'Close',
  help: 'Your yield depends on skills, implants and where you reprocess. Enter what the game shows in the reprocessing window.',
  where: 'Where you reprocess',
  pickerNote: 'Presets assume your skills are at V. Picking one fills the ore field; you can still type over it.',
  steps: { place: 'Place', structure: 'Structure', rig: 'Rig', implant: 'Implant' },
  custom: 'Custom',
  place: { npc: 'NPC station', high: 'High-sec structure', low: 'Low-sec structure', null: 'Null-sec structure' },
  structure: { athanor: 'Athanor', tatara: 'Tatara' },
  rig: { none: 'None', t1: 'T1', t2: 'T2' },
  implant: { 0: 'None', 1: '1 %', 2: '2 %', 4: '4 %' },
  fields: { ore: 'Ore, ice and moon ore (%)', gas: 'Gas (%)', other: 'Everything else (%)', tax: 'Station tax (%)' },
  error: 'Enter a number from 0 to 100.',
  defaultsNote: 'Best-case defaults: null-sec Tatara with a T2 rig and a 4 % implant, gas and everything else at their maximum with skills at V, tax 0 %.',
  reset: 'Reset to defaults',
  cancel: 'Cancel',
  save: 'Save',
} as const;

// ---- A job stopped for this session (board-sync-2026-11-03 section #b8) ----
// logic/statusline.ts: the S36 entry and the S37 row of a job the engine stopped for this session (engine.snapshot().stopped). Texts are the board's, character
// for character.
export const R3 = {
  /** One job of a character: `<Name>: <Data> is stopped for this session. <Reason>` (`data` is an S37 data word; the reason ends in a full stop). */
  one: (who: string, data: string, reason: string) => `${who}: ${data} is stopped for this session. ${reason}`,
  /** The prices job, which belongs to no character (frame 8.8). */
  prices: (reason: string) => `Prices is stopped for this session. ${reason}`,
  /** Several jobs, with Details: `n` characters with a stopped job (the prices job is not counted); `1 character` in the singular, as S36 says it. */
  many: (n: number) => `Some data is stopped for this session for ${n === 1 ? '1 character' : `${n} characters`}.`,
  /** The reason of a store stop, whatever its code (a host SQL or guard error is `bad_params` there): the first sentence of S41.writeFailed. */
  storeReason: 'Assets could not save the last update.',
  /** The reason of a call stop: reasonText with a full stop, as the S37 notes have it. */
  callReason: (code: string, note: string | null) => `${reasonText(code, note)}.`,
  /** The S37 note of a stopped job's row: the reason, then this. */
  rowNote: (reason: string) => `${reason} Stopped for this session.`,
  /** S37 data words of kinds that have a Sync row only while stopped (the words of the blueprint lines; `char_public` uses the Roles word). */
  data: { blueprints: 'Blueprints', corpBlueprints: 'Corp blueprints' },
} as const;

// ---- Station-book stop, a Best mark with no other order, hub dash (board-m4-orders-2026-11-14 section #wb) ----
// The station-book stop reuses S52.stopped for the dash tooltip and for the state line of every added station in the Stations dialog (nothing new here). The other two are new texts.

export const A10 = {
  /** The tooltip of a Best mark when no other order is at the station. `book` is S52.bookAge(); `yours` is fmtIskFull. `No other sell order at Udoven VII, book 9 min old. Your price 489,900 ISK.` */
  bestAlone: (side: 'sell' | 'buy', place: string, book: string, yours: string) => `No other ${side} order at ${place}, ${book}. Your price ${yours}.`,
  /** Dormant (the hub marks are off): the three dashes of a hub order. */
  hubNoTable: 'Hub prices are not available yet.',
  hubNoRow: (hub: string) => `${hub} has no price for this item in the hub table.`,
  hubNoSide: (hub: string, side: 'sell' | 'buy') => `No ${side} orders at ${hub} in the hub table.`,
} as const;
