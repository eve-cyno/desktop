// CSV export of a view model: one long table (the last column, `price_form`, says which form of the ore the price is: `compressed`, `ore` or empty), RFC 4180 quoting, `\n` line ends, formula-injection guard.
import type { Basis } from './prices.js';
import type { OreRow, ViewModel } from './summary.js';

export const CSV_HEADER = 'session_start,character,ore,units,crit_hits,crit_units,m3,price_isk,value_isk,price_basis,price_as_of,reprocessed_value_isk,reprocessed_price_basis,remainder_units,price_form';

/** Spreadsheets run a text cell that starts with one of these as a formula: prefix an apostrophe. */
function guard(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Guard, then quote when the cell has a comma, quote, CR or LF. */
function text(s: string): string {
  const g = guard(s);
  return /[",\r\n]/.test(g) ? `"${g.replace(/"/g, '""')}"` : g;
}

const int = (n: number | null): string => (n === null || !Number.isFinite(n) ? '' : String(Math.round(n)));
const dec2 = (n: number | null): string => (n === null || !Number.isFinite(n) ? '' : n.toFixed(2));

function asOfDate(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '';
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * `asOf` is the average snapshot's date (the server's daily list); `fetchedAt` is when the prices were fetched. A `jita_best_sell` row is order-book data
 * read at fetch time, so its `price_as_of` is the `fetchedAt` date; an `average` row (also a Jita fallback) carries the snapshot date. The rate rows say
 * `mixed`, with no date, when the Jita basis has ores on the average (failed, empty or still pending): their ISK adds up two kinds of price.
 */
export function toCsv(vm: ViewModel, sessionStartLocal: string, basis: Basis, asOf: number | null, fetchedAt: number | null = null): string {
  const start = text(sessionStartLocal);
  const basisName = (fallback: boolean): string => (basis === 'average' || fallback ? 'average' : 'jita_best_sell');
  const dateFor = (name: string): string => (name === 'average' ? asOfDate(asOf) : asOfDate(fetchedAt));
  const lines: string[] = [CSV_HEADER];
  const oreLine = (who: string, o: OreRow): string => {
    const priced = o.price !== null;
    const known = o.repro.reprocessable && o.repro.isk !== null;
    return [
      start, text(who), text(o.ore), String(o.units), String(o.critHits), String(o.critUnits), dec2(o.m3),
      priced ? dec2(o.price) : '', priced ? int(o.isk) : '', priced ? basisName(o.fallback) : '', priced ? dateFor(basisName(o.fallback)) : '',
      known ? int(o.repro.isk) : '', known ? (o.repro.lowerBound === true ? 'partial' : o.repro.mixed && o.repro.allAverage !== true ? 'mixed' : o.repro.mixed ? 'average' : basisName(false)) : '', o.repro.reprocessable ? int(o.repro.remainderUnits) : '', priced ? (o.priceForm ?? '') : '',
    ].join(',');
  };
  for (const c of vm.chars) {
    for (const o of c.ores) lines.push(oreLine(c.label, o));
    lines.push([start, text(c.label), '(residue)', String(c.residueUnits), '', '', dec2(c.residueM3), '', int(c.residueIsk), '', '', '', '', '', ''].join(','));
  }
  for (const o of vm.totalOres) lines.push(oreLine('(total)', o));
  const mixed = (basis === 'jita' && vm.fallbackOres.length + vm.pendingOres.length > 0) || vm.totalOres.some((o) => o.jitaIgnored === true && o.fallback);
  const rateLine = (name: string, v: number | null): string => {
    // unpriced ore types are left out of the rate: the view says "at least", so the file says "partial" (a lower bound), never a full figure
    const partial = vm.unpricedOreTypes > 0;
    const b = mixed ? 'mixed' : partial ? 'partial' : basisName(false);
    return [start, '(total)', name, '', '', '', '', '', int(v), v === null ? '' : b, v === null || mixed || partial ? '' : dateFor(b), '', '', '', ''].join(',');
  };
  lines.push(rateLine('(rate mining)', vm.iskPerHourMining));
  lines.push(rateLine('(rate session)', vm.iskPerHourSession));
  // What the session's ore reprocesses to, after every other row so the earlier ones stay as they were.
  for (const m of vm.products.rows) {
    const b = m.price === null ? '' : basisName(vm.fallbackMaterials.includes(m.name) || vm.pendingMaterials.includes(m.name));
    lines.push([start, '(product)', text(m.name), String(m.qty), '', '', '', dec2(m.price), int(m.isk), b, b === '' ? '' : dateFor(b), '', '', '', ''].join(','));
  }
  return lines.join('\n') + '\n';
}

/** `mining-ledger-YYYY-MM-DD.csv` in local time. */
export function csvName(d: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `mining-ledger-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.csv`;
}
