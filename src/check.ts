/**
 * The redactor of a record that takes in what was redacted elsewhere. It looks for credentials and
 * identifiers once more, by their shape alone, and refuses an item that has one. It changes nothing,
 * and needs no key and no model. A name has no shape, so it does not see one. What the owner's list
 * keeps where the item comes from is let through here too.
 */
import { isDeepStrictEqual } from "node:util";
import { Redactor } from "./redact.ts";

/** Something private is still in an item. It quotes nothing, as a session is shown it. */
export class PrivateValue extends Error {
  override name = "PrivateValue";
}

const nobodyAsked = () => Promise.reject(new Error("No model is asked here."));

const settingsOf = (keep: string[]) => async () => ({
  key: Buffer.alloc(1), // the placeholders are only compared, and then dropped
  keep,
  remove: [],
  names: { find: nobodyAsked, filter: nobodyAsked },
});

export class Checker extends Redactor {
  #shapes = new Redactor(settingsOf([]));

  constructor() {
    super(settingsOf([]));
  }

  /** From now on, the words of this list are let through, and no others. */
  keep(words: string[]) {
    this.#shapes = new Redactor(settingsOf(words));
  }

  override async keyName() {
    return undefined;
  }

  override async redact(texts: readonly string[]) {
    if (!isDeepStrictEqual(await this.#shapes.redact(texts, { readNames: false }), texts))
      throw new PrivateValue(
        "Not saved: it has a credential, an address or a number that is private. Take it out and try again.",
      );
    return [...texts];
  }
}
