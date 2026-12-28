// Business rows in the ESI shape for the fake ESI: wallet, journal, transactions, orders, jobs, contracts.
// Builders take the id and an override object; `businessWorld()` is the small hand world, `journalRows()` and friends generate seeded lists.
import type { BusinessData, EsiContractRow, EsiJobRow, EsiJournalRow, EsiOrderRow, EsiTransactionRow } from '../fakes/esi.js';
import { T } from './packs.js';

/** A fixed instant (2023-11-14T22:13:20Z), the base of the dates below. */
export const NOW = 1_700_000_000_000;
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const iso = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');

export const JITA = 60003760;
export const THE_FORGE = 10000002;
/** A third party: a character that is none of the test characters. */
export const THIRD_PARTY = 777;

export function journalRow(id: number, o: Partial<EsiJournalRow> = {}): EsiJournalRow {
  return { id, date: iso(NOW - id * 60_000), ref_type: 'player_trading', amount: 1000 + id, balance: 1_000_000 + id, description: `entry ${id}`, first_party_id: 9001, second_party_id: THIRD_PARTY, ...o };
}
export function transactionRow(id: number, o: Partial<EsiTransactionRow> = {}): EsiTransactionRow {
  return { transaction_id: id, date: iso(NOW - id * 60_000), type_id: T.tritanium, quantity: 100, unit_price: 5, client_id: THIRD_PARTY, location_id: JITA, is_buy: false, is_personal: true, journal_ref_id: id + 900_000, ...o };
}
/** A sell order by default (no `is_buy_order`, no escrow), personal (`is_corporation` false). */
export function orderRow(id: number, o: Partial<EsiOrderRow> = {}): EsiOrderRow {
  return { order_id: id, type_id: T.shieldExtender, region_id: THE_FORGE, location_id: JITA, range: 'station', price: 110, volume_total: 10, volume_remain: 10, issued: iso(NOW - HOUR), duration: 90, is_corporation: false, ...o };
}
export function buyOrderRow(id: number, escrow: number | undefined, o: Partial<EsiOrderRow> = {}): EsiOrderRow {
  return orderRow(id, { is_buy_order: true, price: 4, volume_total: 1000, volume_remain: 800, min_volume: 1, ...(escrow === undefined ? {} : { escrow }), ...o });
}
/** `status`: active, paused, ready, delivered, cancelled or reverted. */
export function jobRow(id: number, o: Partial<EsiJobRow> = {}): EsiJobRow {
  const status = o.status ?? 'active';
  return {
    job_id: id, installer_id: 9001, facility_id: 60003760, station_id: 60003760, activity_id: 1, blueprint_id: 1_000_000 + id, blueprint_type_id: T.drakeBpc,
    blueprint_location_id: JITA, output_location_id: JITA, runs: 2, status, duration: 3600, start_date: iso(NOW - HOUR), end_date: iso(NOW + HOUR),
    cost: 1500, licensed_runs: 10, probability: 1, product_type_id: T.drake,
    ...(status === 'delivered' ? { completed_date: iso(NOW - 10 * 60_000), completed_character_id: 9001, successful_runs: 2 } : {}), ...o,
  };
}
/** An outstanding item exchange by character 9001 to the public by default. */
export function contractRow(id: number, o: Partial<EsiContractRow> = {}): EsiContractRow {
  return {
    contract_id: id, issuer_id: 9001, issuer_corporation_id: 98000001, assignee_id: 0, acceptor_id: 0, for_corporation: false, availability: 'public', status: 'outstanding',
    type: 'item_exchange', date_issued: iso(NOW - 2 * HOUR), date_expired: iso(NOW + 14 * DAY), price: 1_000_000, reward: 0, volume: 10, start_location_id: JITA, ...o,
  };
}

/** Seeded generators: `n` rows with ids from `from` up, one minute apart going back from NOW. */
export const journalRows = (n: number, from = 1): EsiJournalRow[] => Array.from({ length: n }, (_, i) => journalRow(from + i));
export const transactionRows = (n: number, from = 1): EsiTransactionRow[] => Array.from({ length: n }, (_, i) => transactionRow(from + i));
export const contractRows = (n: number, from = 1): EsiContractRow[] => Array.from({ length: n }, (_, i) => contractRow(from + i, { status: i % 3 === 0 ? 'finished' : 'outstanding' }));

/**
 * The small hand world of two characters (9001 and 9002), as ESI would give it:
 *   9001: wallet 250 000; 5 journal rows; 4 transactions; a sell order (10 Large Shield Extender II), a buy order with escrow, a corporation order;
 *         jobs in every status; contracts of every type, one to 9002, one for the corporation.
 *   9002: wallet 30 000; the contract 9001 issued to it (it is in both lists); nothing else.
 */
export function businessWorld(): Record<number, BusinessData> {
  const own = contractRow(501, { assignee_id: 9002, price: 2_000_000 });
  return {
    9001: {
      wallet: 250_000,
      journal: journalRows(5),
      transactions: transactionRows(4),
      orders: [orderRow(1), buyOrderRow(2, 50_000), orderRow(3, { is_corporation: true, volume_remain: 2, type_id: T.drake })],
      jobs: [jobRow(1), jobRow(2, { status: 'ready' }), jobRow(3, { status: 'delivered' }), jobRow(4, { status: 'cancelled', activity_id: 5 })],
      contracts: [
        own,
        contractRow(502, { type: 'auction', price: 300_000, buyout: 900_000 }),
        contractRow(503, { type: 'courier', price: 0, reward: 5000, collateral: 1_000_000, days_to_complete: 3 }),
        contractRow(504, { status: 'finished', acceptor_id: THIRD_PARTY, date_completed: iso(NOW - HOUR) }),
        contractRow(505, { for_corporation: true, price: 4_000_000 }),
      ],
    },
    9002: { wallet: 30_000, journal: [], transactions: [], orders: [], jobs: [], contracts: [own] },
  };
}
