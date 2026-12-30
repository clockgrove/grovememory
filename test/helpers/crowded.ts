import assert from "node:assert/strict";
import type { Item } from "../../src/items.ts";
import { late, said } from "./items.ts";

export function crowded() {
  const query = "Open the gate.";
  const orders = Array.from({ length: 90 }, (_, n) =>
    said(`go${n}`, 1, { text: query, lasts: "once" }),
  );
  const notes = Array.from(
    { length: 25 },
    (_, n): Item => ({
      ...late,
      id: `note${n}`,
      kind: "note",
      session: "b",
      basis: "inferred",
      text: `Gate hinge number ${n}.`,
    }),
  );
  return { query, orders, notes };
}

export function checkCrowded(text: string, omitted: number) {
  assert.equal(text.match(/FOR THAT ONE TIME/g)?.length, 1);
  assert.equal(new Set(text.match(/Gate hinge number \d+/g)).size, 20);
  assert.ok(text.includes(`ONE OCCASION: ${omitted},`), text);
}
