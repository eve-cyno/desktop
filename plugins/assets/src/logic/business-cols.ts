// The filter columns of the business views: which columns of Orders, Jobs, Wallet Journal and Wallet Transactions a filter can name,
// and of what kind each is. The ids are the table column ids of the views (view/orders.ts, jobs.ts, wallet.ts), so a row a view's cells come from and the row the
// filter reads agree. Place is a text condition here (the business tabs have no place tree). Pure: no DOM, no store.
import type { Field, FieldKind } from '../view/filterentry.js';
import { S30, S31, S32, S55 } from '../strings.js';

/** Whose each line of a business view is (a character id), kept beside the line: a line holds the owner's name only, and no mapper output holds an id. */
export const lineOwner = new WeakMap<object, number>();

export type BusinessView = 'orders' | 'jobs' | 'blueprints' | 'journal' | 'transactions';
export const BUSINESS_VIEWS: readonly BusinessView[] = ['orders', 'jobs', 'blueprints', 'journal', 'transactions'];

const c = (col: string, kind: FieldKind): { col: string; kind: FieldKind } => ({ col, kind });

/** The columns a filter can use on each view, in the table's column order (every Column list follows the table, not the kinds). */
export const BUSINESS_COLS: Record<BusinessView, readonly { col: string; kind: FieldKind }[]> = {
  orders: [
    c('item', 'text'), c('kind', 'text'), c('price', 'number'), c('remaining', 'number'), c('of', 'number'), c('place', 'text'), c('region', 'text'), c('issued', 'date'), c('expires', 'date'),
    c('owner', 'owner'), c('escrow', 'number'),
  ],
  jobs: [c('activity', 'text'), c('blueprint', 'text'), c('product', 'text'), c('runs', 'number'), c('place', 'text'), c('status', 'text'), c('ends', 'date'), c('owner', 'owner')],
  blueprints: [c('name', 'text'), c('kind', 'text'), c('me', 'number'), c('te', 'number'), c('runs', 'number'), c('owner', 'owner'), c('place', 'text'), c('value', 'number')],
  journal: [c('time', 'date'), c('character', 'owner'), c('type', 'text'), c('amount', 'number'), c('balance', 'number'), c('description', 'text'), c('reason', 'text')],
  transactions: [
    c('time', 'date'), c('character', 'owner'), c('item', 'text'), c('quantity', 'number'), c('unitPrice', 'number'), c('total', 'number'), c('kind', 'text'), c('place', 'text'), c('client', 'text'),
  ],
};

const LABELS: Record<BusinessView, Readonly<Record<string, string>>> = {
  orders: S30.columns, jobs: S31.columns, blueprints: S55.columns, journal: S32.journalColumns, transactions: S32.txnColumns,
};

/** The fields of the entry dialog's Column list for a view: the column's name as the table header shows it. */
export function businessFields(view: BusinessView): Field[] {
  return BUSINESS_COLS[view].map((c) => ({ id: c.col, label: LABELS[view][c.col] ?? c.col, kind: c.kind }));
}
