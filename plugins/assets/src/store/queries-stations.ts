// Reads of the outbid marks: the station books, their ages, and where the open orders are. Writes and the watch list are store/stations.ts.
import type { NamedQuery } from './queries.js';

/** Every held book row; the marks read the one of (location, type). */
export const stationBookQuery: NamedQuery = {
  name: 'orders.stationBook', sql: 'SELECT location_id, type_id, best_sell, best_buy, as_of FROM station_book', params: [], keyset: ['location_id', 'type_id'],
};
/** The oldest row of each station's book (`as_of`, unix seconds): the age the Stations dialog shows. */
export const stationAgeQuery: NamedQuery = {
  name: 'orders.stationAge', sql: 'SELECT location_id, MIN(as_of) FROM station_book GROUP BY location_id', params: [], keyset: ['location_id'],
};
/** Who has open orders where (the characters the structure ask names). */
export const orderOwnersQuery: NamedQuery = {
  name: 'orders.placeOwners', sql: "SELECT DISTINCT location_id, owner_char_id FROM market_order WHERE state = 'open'", params: [], keyset: ['location_id', 'owner_char_id'],
};
/** The open orders per place (the second list of the Stations dialog). */
export const orderPlacesQuery: NamedQuery = {
  name: 'orders.places', sql: "SELECT location_id, COUNT(*) FROM market_order WHERE state = 'open' GROUP BY location_id", params: [], keyset: ['location_id'],
};
