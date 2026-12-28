/** The work did not end in time. Whether it is still going somewhere is not known. */
export class TimedOut extends Error {
  readonly name = "TimedOut";
}

/**
 * A phone that loses its signal half way can leave a request waiting for minutes, and the screen
 * at "読み込み中..." with it. The signal ends what listens to it; the promise ends in any case.
 */
export async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimedOut());
      stop.abort();
    }, ms);
  });
  try {
    return await Promise.race([work(stop.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}
