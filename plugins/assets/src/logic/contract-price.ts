// The Price figure of a contract line (shared by the Contracts tab and its CSV export): an auction's buyout while the contract is outstanding and the buyout
// is above 0 (what Worth counts), else the ESI price. Pure.
export function shownPrice(c: { type: string; status: string; price: number | null; buyout?: number | null }): number | null {
  return c.type === 'auction' && c.status === 'outstanding' && c.buyout != null && c.buyout > 0 ? c.buyout : c.price;
}
