/** Stable 0..n-1 slot of a key (FNV-1a), to spread periodic work evenly over n rounds. */
export function stableSlot(key: string, n: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % n;
}
