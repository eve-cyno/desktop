// The reads of the business tabs (Orders, Jobs, Wallet, Contracts): one named query per tab, whole tables of the owners in the store,
// ordered by their key. Every read of owned rows takes `owners`, the characters the host lists now: a character the host no longer lists
// is hidden at once, though its rows stay stored until the removal guard deletes them; its rows never reach a tab, a footer, a banner or a CSV. The page
// maps the rows (pages/business-page.ts); the rules of the footer are logic/worth.ts's, so the order query returns the columns `worth.orders` does
// (`orderRowOf` reads them) plus the ones the table shows.
import type { NamedQuery } from './queries.js';

/** The SQL condition "the owner is one of `owners`", over a JSON array parameter (`ownersParam`). */
const listed = (param: number, col = 'owner_char_id'): string => `${col} IN (SELECT value FROM json_each(?${param}))`;
const ownersParam = (owners: readonly number[]): string => JSON.stringify([...owners]);

/** Personal orders of every state (open, gone, and the final ones history gave; not a corporation's) of the listed owners; the footer takes the open ones only, with the price book entry and the custom item price of each type. */
export function ordersPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.orders',
    sql: `SELECT o.owner_char_id, o.holder_id, o.order_id, o.type_id, o.is_buy, o.price, o.volume_remain, o.volume_total, o.location_id, o.region_id, o.issued_at,
  o.duration, o.escrow, o.state, o.is_corporation, p.average, p.adjusted, c.isk AS custom
 FROM market_order o
 LEFT JOIN price p ON p.type_id = o.type_id
 LEFT JOIN custom_price c ON c.type_id = o.type_id AND c.variant = 'item'
 WHERE o.is_corporation = 0 AND o.holder_id = o.owner_char_id AND ${listed(1, 'o.owner_char_id')}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'order_id'],
  };
}

/** The SQL condition "the holder is one of `corps`", over a JSON array parameter. */
const corpsIn = (param: number, col = 'holder_id'): string => `${col} IN (SELECT value FROM json_each(?${param}))`;

/**
 * The orders of the corporations `corps`, read by listed characters (`readers`): the same columns as `business.orders`, rows of every state the
 * corporation's route gave. A corporation's order has `holder_id` = the corporation and `owner_char_id` = its reader; `is_corporation` is 1 on all of them, so it is no filter here.
 */
export function corpOrdersPageQuery(readers: readonly number[], corps: readonly number[]): NamedQuery {
  return {
    name: 'business.corpOrders',
    sql: `SELECT o.owner_char_id, o.holder_id, o.order_id, o.type_id, o.is_buy, o.price, o.volume_remain, o.volume_total, o.location_id, o.region_id, o.issued_at,
  o.duration, o.escrow, o.state, o.is_corporation, p.average, p.adjusted, c.isk AS custom
 FROM market_order o
 LEFT JOIN price p ON p.type_id = o.type_id
 LEFT JOIN custom_price c ON c.type_id = o.type_id AND c.variant = 'item'
 WHERE o.holder_id <> o.owner_char_id AND ${listed(1, 'o.owner_char_id')} AND ${corpsIn(2, 'o.holder_id')}`,
    params: [ownersParam(readers), ownersParam(corps)], keyset: ['owner_char_id', 'holder_id', 'order_id'],
  };
}

/** The industry jobs of the corporations `corps`, read by listed characters; the columns of `business.jobs`. */
export function corpJobsPageQuery(readers: readonly number[], corps: readonly number[]): NamedQuery {
  return {
    name: 'business.corpJobs',
    sql: `SELECT owner_char_id, holder_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, facility_id, station_id, start_at, end_at, completed_at
 FROM industry_job WHERE holder_id <> owner_char_id AND ${listed(1)} AND ${corpsIn(2)}`,
    params: [ownersParam(readers), ownersParam(corps)], keyset: ['owner_char_id', 'holder_id', 'job_id'],
  };
}

/** The wallet divisions (1 to 7) of the corporations `corps`, read by listed characters: one row per division. */
export function corpWalletBalancesQuery(readers: readonly number[], corps: readonly number[]): NamedQuery {
  return {
    name: 'business.corpWalletBalances',
    sql: `SELECT owner_char_id, holder_id, division, balance, as_of FROM wallet WHERE holder_id <> owner_char_id AND ${listed(1)} AND ${corpsIn(2)}`,
    params: [ownersParam(readers), ownersParam(corps)], keyset: ['owner_char_id', 'holder_id', 'division'],
  };
}

/** Every industry job the store holds of the listed owners (it keeps jobs ESI no longer lists). Personal only: a corporation's jobs have `holder_id` = the corporation. */
export function jobsPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.jobs',
    sql: `SELECT owner_char_id, holder_id, job_id, activity_id, status, blueprint_type_id, product_type_id, runs, facility_id, station_id, start_at, end_at, completed_at
 FROM industry_job WHERE holder_id = owner_char_id AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'job_id'],
  };
}

/** The sync rows of a business kind of the listed owners: who is not granted (`scope_missing`) and who needs re-authorising (`reauth`, data from `last_ok_at`). */
export function kindStateQuery(kind: 'orders' | 'jobs' | 'wallet' | 'contracts', owners: readonly number[]): NamedQuery {
  return {
    name: 'business.state',
    sql: `SELECT owner_char_id, subject_id, state, last_ok_at FROM sync_state WHERE kind = ?1 AND ${listed(2)}`,
    params: [kind, ownersParam(owners)], keyset: ['owner_char_id', 'subject_id'],
  };
}

/** The place names the user and the structure lookups gave (the same two reads as the list's places). */
export function placeNamesQuery(): NamedQuery {
  return { name: 'business.placeNames', sql: 'SELECT location_id, name, system_id FROM place_name', params: [], keyset: ['location_id'] };
}

/** The wallet balance of every listed owner's own wallet (division 1: the corporation divisions are a later holder kind). */
export function walletBalancesQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.walletBalances',
    sql: `SELECT owner_char_id, holder_id, division, balance, as_of FROM wallet WHERE holder_id = owner_char_id AND division = 1 AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'division'],
  };
}

/**
 * Every journal entry the store holds of the listed owners' own wallets (it keeps what ESI no longer lists). The page reads them all at once
 * (`store.all` walks the keyset pages to the end; the view windows the drawing); reading a page at a time is not done yet.
 */
export function journalPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.journal',
    sql: `SELECT owner_char_id, holder_id, division, id, at, ref_type, amount, balance, description, reason
 FROM journal WHERE holder_id = owner_char_id AND division = 1 AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'division', 'id'],
  };
}

/** Every wallet transaction the store holds of the listed owners' own wallets. */
export function txnPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.txn',
    sql: `SELECT owner_char_id, holder_id, division, id, at, type_id, quantity, unit_price, client_id, location_id, is_buy
 FROM txn WHERE holder_id = owner_char_id AND division = 1 AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'division', 'id'],
  };
}

/**
 * The personal contracts of the listed owners: issued by or assigned to the holder, not for a corporation (a NULL `for_corporation` is false). Counting
 * a contract at its issuer only is a Worth rule, not a display rule: the tab lists assigned contracts too, and the page keeps one row per contract
 * (`contractsOnce`: the issuer's row of an own-to-own contract). A contract the holder is neither party of (an acceptor only) is not listed.
 */
export function contractsPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.contracts',
    sql: `SELECT owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, assignee_id, issued_at, expires_at, price, buyout, reward, collateral, volume, title,
  start_location_id, end_location_id
 FROM contract WHERE (issuer_id = holder_id OR assignee_id = holder_id) AND COALESCE(for_corporation, 0) = 0 AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'contract_id'],
  };
}

/**
 * The corporation contracts of the listed owners: the contracts in a listed character's ESI contract list with
 * `for_corporation = 1`, whoever the parties are (a corporation issued or received them; the character is only on their list). Same columns as
 * `business.contracts`, so the same lines and the same CSV serve both sub-tabs. They are never in the personal query and never in Worth.
 */
export function corporationContractsPageQuery(owners: readonly number[]): NamedQuery {
  return {
    name: 'business.corporationContracts',
    sql: `SELECT owner_char_id, holder_id, contract_id, contract_type, status, issuer_id, issuer_corporation_id, assignee_id, issued_at, expires_at, price, buyout, reward, collateral, volume, title,
  start_location_id, end_location_id
 FROM contract WHERE for_corporation = 1 AND ${listed(1)}`,
    params: [ownersParam(owners)], keyset: ['owner_char_id', 'holder_id', 'contract_id'],
  };
}

/** The names ESI gave the listed owners for ids (clients, issuers, assignees); an empty name means none. */
export function entityNamesQuery(owners: readonly number[]): NamedQuery {
  return { name: 'business.entityNames', sql: `SELECT owner_char_id, entity_id, name FROM entity_name WHERE ${listed(1)}`, params: [ownersParam(owners)], keyset: ['owner_char_id', 'entity_id'] };
}

/** `meta.first_run_done_at`: when Assets began reading (the Wallet note's `since`). */
export function firstRunQuery(): NamedQuery {
  return { name: 'business.firstRun', sql: "SELECT key, value FROM meta WHERE key = 'first_run_done_at'", params: [], keyset: ['key'] };
}
