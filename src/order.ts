const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export const bySaidAt = (a: { saidAt: string }, b: { saidAt: string }) =>
  compare(a.saidAt, b.saidAt);

/** By the time something was said, then by id, so that every reader has one order. */
export const inOrder = (
  a: { saidAt: string; id: string },
  b: { saidAt: string; id: string },
): number => bySaidAt(a, b) || compare(a.id, b.id);

export const byReceipt = (a: { receivedAt: string }, b: { receivedAt: string }) =>
  compare(a.receivedAt, b.receivedAt);

export const byReceiptThenId = (
  a: { receivedAt: string; id: string },
  b: { receivedAt: string; id: string },
) => byReceipt(a, b) || compare(a.id, b.id);

export const byTime = (a: { at: string }, b: { at: string }) => compare(a.at, b.at);

export const justBefore = (at: string) => new Date(Date.parse(at) - 1).toISOString();

export const earliest = (some: Iterable<{ saidAt: string }>) =>
  [...some].map(({ saidAt }) => saidAt).sort()[0];
