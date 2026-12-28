// SQL of the Worth tab's page: the legend read. The business rows of the `worth` request come from queries-worth.ts (the value point's reads), so both paths share
// the same rows and null rules.
import type { NamedQuery } from './queries.js';

/** `worthpage.legend`: the price book time, the number of custom prices and the time of the latest one (the legend and the `Custom prices (n)` link). One row. */
export function pageLegendQuery(): NamedQuery {
  return {
    name: 'worthpage.legend',
    sql: `SELECT (SELECT fetched_at FROM price_book WHERE id = 1) AS fetched_at, (SELECT COUNT(*) FROM custom_price) AS n, (SELECT MAX(set_at) FROM custom_price) AS set_at`,
    params: [],
  };
}
