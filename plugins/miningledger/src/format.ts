// Pure ISK formatting shared by view.ts and summary.ts (no DOM, no host).

export interface IskText { num: string; unit: 'k' | 'M' | 'B' }

/** ISK in millions ("M") below 1,000 M, in billions ("B") from there, and in thousands ("k") for a non-zero value that would print as 0.00 M; the unit is decided after rounding, so 999,995,000 reads "1.00 B", not "1000.00 M". Null when not a finite number. */
export function iskText(n: number | null): IskText | null {
  if (n === null || !Number.isFinite(n)) return null;
  const m = (n / 1e6).toFixed(2);
  if (n !== 0 && Number(m) === 0) {
    const k = (Math.abs(n) / 1e3).toFixed(2), sign = n < 0 ? '-' : '';
    return { num: Number(k) === 0 ? `${sign}<0.01` : `${sign}${k}`, unit: 'k' };
  }
  if (n < 1e9 && Number(m) < 1000) return { num: m, unit: 'M' };
  return { num: (n / 1e9).toFixed(2), unit: 'B' };
}

/** "2.23 B" / "13.94 M", or null when not a finite number. */
export function iskLabel(n: number | null): string | null {
  const t = iskText(n);
  return t === null ? null : `${t.num} ${t.unit}`;
}
