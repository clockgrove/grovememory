import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "../../src/connect.ts";
import { saveExtracts } from "../../src/extracts.ts";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { Usage } from "../../src/usage.ts";
import { day } from "./items.ts";
import { testRedactor } from "./redactor.ts";

export async function batch(
  root: string,
  during: () => void | Promise<void>,
  onPiece?: () => void,
  beforeExtract?: () => Promise<void>,
) {
  const session = "kiln";
  const receivedAt = day(29);
  const record = new MemoryRecord(
    new LocalFolder(join(root, "record")),
    testRedactor(),
    () => new Date(receivedAt),
  );
  const usage = new Usage(new LocalFolder(join(root, "usage")), "hook");
  await connect(root, session, true);
  const expected = Array.from({ length: 12 }, (_, i) => {
    const saidAt = day(2 * i + 2);
    return {
      kind: "extract",
      id:
        "extract-" +
        createHash("sha256")
          .update(session + " " + saidAt)
          .digest("hex"),
      receivedAt,
      session,
      saidAt,
      until: saidAt,
      text: "Check glaze " + i,
      decisions: [],
      messages: ["pot-" + i],
    };
  });
  await usage.add(
    ...expected.map(({ messages }, i) => ({
      kind: "told" as const,
      session,
      at: day(2 * i + 1),
      messages,
      on: "SessionStart" as const,
      left: 0,
      characters: 1,
    })),
  );
  await writeFile(
    join(root, "kiln.jsonl"),
    expected
      .map(
        ({ saidAt, text }) =>
          JSON.stringify({
            type: "assistant",
            sessionId: session,
            timestamp: saidAt,
            message: { content: [{ type: "text", text }] },
          }) + "\n",
      )
      .join(""),
  );
  const shorten = record.shortenExtract.bind(record);
  let calls = 0;
  record.shortenExtract = async (parts) => {
    onPiece?.();
    if (++calls === 2) await during();
    return shorten(parts);
  };
  await saveExtracts(
    record,
    usage,
    [root],
    root,
    () => true,
    new AbortController().signal,
    "",
    Date.parse(receivedAt),
    beforeExtract,
  );
  assert.equal(calls, expected.length);
  assert.deepEqual(
    (await record.items()).sort((a, b) => a.saidAt.localeCompare(b.saidAt)),
    expected,
  );
}
