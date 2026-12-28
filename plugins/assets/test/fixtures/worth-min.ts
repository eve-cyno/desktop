// Small inline fixture for the first worth tests. Not the shared fixtures/worth.ts.
import type { AssetGroup, ContractItemRow, ContractRow, HolderData, OrderRow, PriceCtx } from '../../src/logic/worth.js';

export const H = 3_600_000;
export const MIN = 60_000;
/** T0: the asset snapshot time of character A (D_A). */
export const T0 = 1_800_000_000_000;
export const NOW = T0 + 30 * MIN;

export const A = 9001, B = 9002, THIRD = 777;
/** Types: Tritanium 5, Module X 100, Ship S 1 000 000, BPC (copy, no entry), M (no price), J (adjusted 40 only). */
export const TYPE = { trit: 34, modX: 2001, shipS: 2002, bpc: 2003, m: 2004, j: 2005 } as const;

export const customs = new Map<string, number>();
export function prices(over: Partial<PriceCtx> = {}): PriceCtx {
  return {
    book: { fetchedAt: NOW - H },
    prices: new Map([
      [TYPE.trit, { average: 5, adjusted: 4 }], [TYPE.modX, { average: 100, adjusted: 90 }], [TYPE.shipS, { average: 1_000_000, adjusted: 900_000 }],
      [TYPE.j, { average: null, adjusted: 40 }],
    ]),
    custom: (t, v) => customs.get(`${t}:${v}`),
    now: NOW, staleHours: 6, ...over,
  };
}

export const group = (typeId: number, quantity: number, rows = 1, isCopy = false): AssetGroup => ({ typeId, isCopy, quantity, rows });

export function sell(typeId: number, volumeRemain: number, issuedAt: number, over: Partial<OrderRow> = {}): OrderRow {
  return { typeId, isBuy: false, volumeRemain, escrow: null, issuedAt, state: 'open', isCorporation: false, ...over };
}
export function buy(escrow: number | null, over: Partial<OrderRow> = {}): OrderRow {
  return { typeId: TYPE.modX, isBuy: true, volumeRemain: 1, escrow, issuedAt: T0 - H, state: 'open', isCorporation: false, ...over };
}
export function contract(contractId: number, over: Partial<ContractRow> = {}): ContractRow {
  return {
    contractId, contractType: 'item_exchange', status: 'outstanding', issuerId: A, assigneeId: null, acceptorId: null,
    forCorporation: false, price: 0, buyout: null, issuedAt: T0 - H, expiresAt: null, items: null, ...over,
  };
}

/** Holder A with no data on any endpoint but the assets snapshot time; tests fill the endpoints they use. */
export function holder(over: Partial<HolderData> = {}): HolderData {
  return { holderId: A, dataAsOf: T0, assets: null, wallet: null, orders: null, contracts: null, ...over };
}

export const citem = (typeId: number, quantity: number, isCopy = false): ContractItemRow => ({ typeId, isCopy, quantity });
