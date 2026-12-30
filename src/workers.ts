/** Does some work for each item, `atOnce` of them at a time. Once `ending` is aborted it begins no more. */
export async function forEach<T>(
  items: Iterable<T> | AsyncIterable<T> | Iterator<T> | AsyncIterator<T>,
  atOnce: number,
  work: (item: T) => Promise<void>,
  ending?: AbortSignal,
): Promise<void> {
  if (!Number.isInteger(atOnce) || atOnce < 1) throw new Error("atOnce is a whole number from 1.");
  // Share one cursor. In particular, never materialize the log or record stream.
  const waiting =
    Symbol.asyncIterator in items
      ? items[Symbol.asyncIterator]()
      : Symbol.iterator in items
        ? items[Symbol.iterator]()
        : items;
  let stopped = false;
  const worker = async () => {
    try {
      while (!stopped && !ending?.aborted) {
        const next = await waiting.next();
        if (next.done || stopped || ending?.aborted) return;
        await work(next.value);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
  // Wait for all of them, so no work goes on after this returns or throws.
  const ends = await Promise.allSettled(Array.from({ length: atOnce }, worker));
  const failed = ends.find((end) => end.status === "rejected");
  if (stopped || ending?.aborted) await waiting.return?.();
  if (failed) throw failed.reason;
}

export const inParts = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, n) =>
    list.slice(n * size, (n + 1) * size),
  );
