import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { summarizer } from "../../src/daily.ts";
import { createPageData } from "../../src/page-data.ts";
import { madeUp } from "../../src/page-made-up.ts";
import { ServedRecord } from "../../src/served-record.ts";
import { Checker } from "../../src/check.ts";
import { JUDGES } from "../../src/acted.ts";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { Usage, type EventOf } from "../../src/usage.ts";
import { day, said } from "./items.ts";
import { testRedactor } from "./redactor.ts";

export async function example(t: TestContext, count = 2) {
  const root = await mkdtemp(join(tmpdir(), "checks-"));
  t.after(() => rm(root, { recursive: true }));
  const checks = new LocalFolder(root);
  const record = new MemoryRecord(new LocalFolder(join(root, "record")), testRedactor());
  const usage = new Usage(checks, "feeder");
  for (const { receivedAt: _, ...item } of said("rule123", 1, { text: "Paint the door green." }))
    await record.add(item);
  for (let i = 0; i < count; i++) {
    const session = "shop" + i;
    const extract = "extract-" + i;
    await record.add({
      kind: "extract",
      id: extract,
      session,
      saidAt: day(2),
      until: day(2),
      decisions: i % 2 ? [] : ["rule123"],
      messages: [],
      text: "I was told by memory.\n\nPainted panel " + i + ".",
    });
    for (const role of ["one", "other"] as const) {
      await usage.add({
        at: day(2),
        kind: "assessment",
        session,
        subject: "rule123",
        extract,
        role,
        model: JUDGES[role],
        wording: "s5",
        answer: i % 2 ? "by" : "against",
        validity: i === 3 ? "never" : "holds",
      });
    }
  }
  const items = await record.items();
  const { events } = await usage.events();
  const votes = events.filter((e): e is EventOf<"assessment"> => e.kind === "assessment");
  let now = new Date(day(3));
  const store = {
    ...(await madeUp("none", now, "UTC")),
    record: await ServedRecord.open(
      new LocalFolder(join(root, "record")),
      new Checker(),
      async () => {},
      () => () => {},
    ),
    checks,
    now: () => now,
    days: async () => [
      summarizer(
        { events: votes, damaged: [] },
        items,
        "UTC",
      )(votes[0]?.at.slice(0, 10) ?? day(2).slice(0, 10)),
    ],
  };
  const data = createPageData(store);
  return {
    store,
    items,
    usage,
    votes,
    data,
    read: async () => (await data.overview({ range: "7d" })).checks!,
    advance: () => {
      now = new Date(+now + 7 * 86400000);
      for (const vote of votes)
        vote.at = new Date(Date.parse(vote.at) + 7 * 86400000).toISOString();
    },
  };
}
