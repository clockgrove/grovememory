/** A redactor for tests, with no model: what it finds is given. */
import { type NameFinder, Redactor, type Settings } from "../../src/redact.ts";

export const TEST_KEY = Buffer.alloc(32, 7);

type Given = Partial<Omit<Settings, "names">> & {
  names?: string[] | NameFinder["find"];
  finder?: NameFinder;
};

/** Takes each of `names` for a private person, or whatever it finds when it is a function. */
export const testRedactor = ({ names = [], finder, ...settings }: Given = {}) =>
  new Redactor(async () => ({
    key: TEST_KEY,
    keep: [],
    remove: [],
    names: finder ?? {
      find: typeof names === "function" ? names : async () => names,
      filter: async (_, found) => found.map((value) => ({ type: "person", value })),
    },
    ...settings,
  }));
