// The CSVs of the business tabs (stable column names of Orders, Jobs, Wallet, Contracts CSVs, in snake case after their table columns,
// with ids added). Pure: lines in, raw cells out (logic/csv.ts CsvCell): numbers unformatted, times as CsvTime (ISO UTC in the file), a missing value null,
// ESI's words (order kind, job status, journal type, contract type and status) as sent. Each header is the tab's columns in the screen's order, then the id.
//
// Choices made here:
//   orders        kind `buy` or `sell`; `of` is the order's total volume, `remaining` what is left
//   blueprints    kind `original` or `copy`; `originals` is the number of originals of a stack (empty for a copy); me, te and runs are empty when not known; `value` follows the price basis
//   jobs          `ends` is the job's end time (ESI end_date), whatever its status
//   wallet        one CSV per sub-tab: `wallet-journal` and `wallet-transactions` in the file name; a transaction's kind is `buy` or `sell`
import type { CsvCell } from './csv.js';
import type { OrderLine } from '../view/orders.js';
import type { JobLine } from '../view/jobs.js';
import type { BlueprintLine } from '../view/blueprints.js';
import type { JournalLine, TxnLine } from '../view/wallet.js';
import type { ContractLine } from '../view/contracts.js';
import { shownPrice } from './contract-price.js';

const t = (ms: number | null): CsvCell => (ms === null ? null : { utcMs: ms });

export const ORDERS_CSV_HEADER: readonly string[] = ['item', 'kind', 'price', 'remaining', 'of', 'place', 'region', 'issued', 'expires', 'owner', 'escrow', 'state', 'order_id'];
export const ordersCsvRow = (o: OrderLine): CsvCell[] => [
  o.item, o.buy ? 'buy' : 'sell', o.price, o.remain, o.total, o.place, o.region, t(o.issuedAt), t(o.expiresAt), o.owner, o.escrow, o.state, o.id,
];

export const JOBS_CSV_HEADER: readonly string[] = ['activity', 'blueprint', 'product', 'runs', 'place', 'status', 'ends', 'owner', 'job_id'];
export const jobsCsvRow = (j: JobLine): CsvCell[] => [j.activity, j.blueprint, j.product, j.runs, j.place, j.status, t(j.endAt), j.owner, j.id];

export const BLUEPRINTS_CSV_HEADER: readonly string[] = ['name', 'kind', 'originals', 'me', 'te', 'runs', 'owner', 'place', 'value', 'item_id'];
export const blueprintsCsvRow = (b: BlueprintLine): CsvCell[] => [b.name, b.copy ? 'copy' : 'original', b.copy ? null : b.stack, b.me, b.te, b.runs, b.owner, b.place, b.value !== null && Number.isFinite(b.value) ? b.value : null, b.id];

export const JOURNAL_CSV_HEADER: readonly string[] = ['time', 'character', 'type', 'amount', 'balance', 'description', 'reason', 'journal_id'];
export const journalCsvRow = (j: JournalLine): CsvCell[] => [t(j.at), j.owner, j.refType, j.amount, j.balance, j.description, j.reason, j.id];

export const TRANSACTIONS_CSV_HEADER: readonly string[] = ['time', 'character', 'item', 'quantity', 'unit_price', 'total', 'kind', 'place', 'client', 'transaction_id'];
export const transactionsCsvRow = (x: TxnLine): CsvCell[] => [
  t(x.at), x.owner, x.item, x.quantity, x.unitPrice, x.quantity * x.unitPrice, x.buy ? 'buy' : 'sell', x.place, x.client, x.id,
];

export const CONTRACTS_CSV_HEADER: readonly string[] = [
  'type', 'status', 'title', 'issuer', 'assignee', 'price', 'reward', 'collateral', 'volume', 'issued', 'expires', 'from', 'to', 'owner', 'contract_id',
];
export const contractsCsvRow = (c: ContractLine): CsvCell[] => [
  c.type, c.status, c.title, c.issuer, c.assignee, shownPrice(c), c.reward, c.collateral, c.volume, t(c.issuedAt), t(c.expiresAt), c.from, c.to, c.owner, c.id,
];
