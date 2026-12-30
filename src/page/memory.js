/**
 * The page's side of the routes in `src/page.ts`: what it reads, and what became of each tap. It
 * draws nothing. A tap counts as saved only when the server has said so.
 */
/** @import { Says } from "../page-data.ts" */

/** Why nothing came back: `offline`, `signed out` or `failed`. */
export class NoAnswer extends Error {
  /** @param {"offline" | "signed out" | "failed"} why */
  constructor(why, status = 0, detail = "") {
    super(why);
    this.why = why;
    this.status = status;
    this.detail = detail;
  }
}

// Carry case openings on the next ordinary page request.
const pending = new Set();
export function opened(/** @type {string} */ id) {
  pending.add(id);
}

/**
 * @param {string} path
 * @param {RequestInit} [how]
 */
async function ask(path, how) {
  let answer;
  const cases = [...pending].slice(0, 32);
  try {
    // Sign-in sends a page that is no longer signed in to another address.
    answer = await fetch(path, {
      ...{ redirect: "manual", signal: AbortSignal.timeout(20_000) },
      ...how,
      ...(cases.length && { headers: { ...how?.headers, "X-Opened-Cases": cases.join(",") } }),
    });
  } catch {
    throw new NoAnswer("offline");
  }
  if (answer.type === "opaqueredirect" || answer.status === 401) throw new NoAnswer("signed out");
  if (!answer.ok) {
    const body = await answer.json().catch(() => null);
    throw new NoAnswer("failed", answer.status, typeof body?.error === "string" ? body.error : "");
  }
  try {
    for (const id of cases) pending.delete(id);
    return await answer.json();
  } catch {
    throw new NoAnswer("failed");
  }
}

/**
 * @param {string} name
 * @param {Record<string, string>} [asked]
 */
export const read = (name, asked = {}) =>
  ask(`/page/${name}${Object.keys(asked).length ? `?${new URLSearchParams(asked)}` : ""}`);

/**
 * @param {string} name
 * @param {object} sent
 */
export const send = (name, sent) =>
  ask(`/page/${name}`, {
    ...{ method: "POST", headers: { "content-type": "application/json" } },
    // It still goes out when the page is closed right after the tap.
    ...{ body: JSON.stringify(sent), keepalive: true },
  });

/**
 * A tap on one decision that is not done yet. `why` is set when it failed.
 * @typedef {{ id: string, says: Says, cleanup?: string, why?: NoAnswer["why"] } &
 *   ({ step: "saving", sampled: boolean } | { step: "undoing" })} Tap
 */

/** Those on their way or failed, by the decision. One that is done is not here. @type {Map<string, Tap>} */
export const taps = new Map();

/**
 * Sends a tap, and gives the correction once the server has saved it, or undefined. `changed` is
 * called at each step. Sent again after a failure it keeps its id, so it is saved once, whatever
 * became of the first.
 * @param {string} decision
 * @param {{ says: Says, sampled: boolean }} given
 * @param {() => void} changed
 */
export async function tap(decision, { says, sampled }, changed) {
  const last = taps.get(decision);
  if (last && !last.why) return undefined;
  const isSame = last?.step === "saving" && last.says === says;
  // A retry from Decisions can finish a spot check started on Today.
  const id = isSame ? last.id : `tap-${crypto.randomUUID()}`;
  if (isSame) sampled = last.sampled;
  // A lost response may hide a saved answer. Finish retracting it before
  // changing answers, even if the retraction itself loses its response.
  const cleanup = last?.cleanup ?? (last?.step === "saving" && !isSame ? last.id : undefined);
  const pending = /** @type {Tap} */ ({ id, says, sampled, step: "saving", cleanup });
  const isSaved = await go(decision, pending, changed, async () => {
    if (cleanup) {
      await retract(cleanup);
      delete pending.cleanup;
    }
    await send("tap", { id, decision, says, sampled });
  });
  return isSaved ? { id, says, at: new Date().toISOString() } : undefined;
}

/** A lost reply may mean the write never arrived. @param {string} id */
export async function retract(id) {
  try {
    await send("undo", { id });
  } catch (error) {
    if (!(error instanceof NoAnswer && error.status === 404)) throw error;
  }
}

/**
 * Takes a saved correction back, and says whether the server has done so.
 * @param {string} decision
 * @param {{ id: string, says: Says }} saved
 * @param {() => void} changed
 */
export async function undo(decision, { id, says }, changed) {
  const last = taps.get(decision);
  if (last && !last.why) return false;
  return go(decision, { id, says, step: "undoing" }, changed, () => send("undo", { id }));
}

/**
 * @param {string} decision
 * @param {Tap} tap
 * @param {() => void} changed
 * @param {() => Promise<unknown>} work
 */
async function go(decision, tap, changed, work) {
  taps.set(decision, tap);
  changed();
  try {
    await work();
    taps.delete(decision);
    return true;
  } catch (error) {
    taps.set(decision, { ...tap, why: error instanceof NoAnswer ? error.why : "failed" });
    changed();
    return false;
  }
}

/** @param {string} id @param {boolean} on */
export const changeSession = (id, on) => send("session", { id, on });

/** @param {boolean} off */
export const turn = (off) => send("off", { off });
