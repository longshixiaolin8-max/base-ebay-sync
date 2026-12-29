/** How long a notice stays: long enough to read. Many say what went wrong nowhere else, and six seconds was the same for 5 words and for 100. */
export function toastMs(message: string): number {
  return Math.min(30_000, Math.max(6_000, 4_000 + message.length * 150));
}
