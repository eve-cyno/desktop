// Counts digests in flight. subtle.digest finishes on a worker thread, so a test clock cannot know by counting ticks that the work is done; it waits on this.
let n = 0;
export const digestsInFlight = (): number => n;
export async function trackDigest<T>(work: Promise<T>): Promise<T> {
  n++;
  try { return await work; } finally { n--; }
}
