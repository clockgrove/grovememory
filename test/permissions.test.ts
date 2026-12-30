import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { keptBriefs } from "../src/brief.ts";
import type { Item } from "../src/items.ts";
import { createServer } from "../src/mcp.ts";
import { setAudience } from "../src/owner.ts";
import { MemoryRecord } from "../src/record.ts";
import { LocalFolder } from "../src/storage.ts";
import { standings } from "../src/view.ts";
import { day, does, late, readingOf, said } from "./helpers/items.ts";
import { testRedactor } from "./helpers/redactor.ts";

test("permission audience follows the session in lists, changes, briefs, history and search", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const record = new MemoryRecord(new LocalFolder(dir), testRedactor());
  const add = async (...items: Item[]) => {
    for (const { receivedAt: _, ...item } of items) await record.add(item);
  };
  const callAs = async (session: string) => {
    const [near, far] = InMemoryTransport.createLinkedPair();
    await createServer({
      record,
      session,
      briefs: keptBriefs({}),
      search: {
        async search(items, _query, { keep }) {
          return items.filter((item) => keep(item.id)).map((item) => ({ item }));
        },
      },
    }).connect(far);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(near);
    t.after(() => client.close());
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const [{ text }] = result.content as [{ text: string }];
      assert.ok(!result.isError, text);
      return text;
    };
  };
  const other = await callAs("b");
  const since = /^Cursor: (.*)$/m.exec(await other("what_holds"))?.[1];
  assert.ok(since);
  const local = { all: false, sensitive: false };
  const shared = { all: true, sensitive: false };
  await add(
    ...said("preview", 1, { text: "Run previews freely", permission: local }),
    ...said("once", 2, {
      lasts: "once",
      text: "Delete that draft",
      permission: { all: true, sensitive: true },
    }),
    ...said("colour", 2, { text: "Use amber" }),
    ...said("hold", 2, { text: "Wait for review", holdsBack: true }),
    ...said("test", 2, {
      text: "Run unit tests",
      words: "Every session may run unit tests.",
      permission: shared,
    }),
    ...said("release", 2, {
      text: "Publish the builds",
      words: "Everyone may ship it.",
      permission: { ...shared, sensitive: true },
    }),
    { ...late, kind: "copy", id: "branch", of: "a", session: "fork", until: day(1) },
    ...said("later", 3, { text: "Regenerate icons", permission: local }),
  );
  for (const answer of [
    await other("what_holds"),
    await other("what_changed", { since }),
    await other("search_memory", { query: "actions", once: true }),
    await other("what_holds", { project: "shed", show: "brief" }),
  ]) {
    assert.doesNotMatch(
      answer,
      /Run previews freely|Delete that draft|Regenerate icons|Everyone may ship it/,
    );
    for (const words of [
      "Use amber",
      "Wait for review",
      "Run unit tests",
      "Every session may run unit tests.",
      "covers nothing else",
      "ASK FIRST",
      "allowed this elsewhere",
      "Publish the builds",
      "does not answer a permission prompt of Claude Code",
    ])
      assert.ok(answer.includes(words), answer);
  }
  const fork = await callAs("fork");
  const copied = await fork("what_holds");
  assert.match(copied, /Run previews freely/);
  assert.doesNotMatch(copied, /Regenerate icons/);
  const own = await callAs("a");
  assert.match(await own("what_holds", { show: "once" }), /Delete that draft/);
  assert.doesNotMatch(await other("what_holds", { show: "once" }), /Delete that draft/);
  assert.match(await own("what_holds"), /Everyone may ship it/);
  for (const format of ["history", "aidr"]) {
    const history = await other("statement_history", { id: "test", format });
    assert.match(history, /covers nothing else/);
    assert.match(history, /does not answer a permission prompt of Claude Code/);
  }
  // The same message starts out with a decision from before the permission field.
  const old = "You may redraw maps";
  await add(said("old", 1, { text: old })[0]!, ...readingOf("m-old", [old], true));
  assert.match(await other("what_holds"), /redraw maps/);
  const reread = readingOf("m-old", [old]);
  for (const item of reread) {
    if (item.kind === "decision")
      Object.assign(item, { permission: local, was: ["m-old-first-d1"] });
    if (item.kind === "reading") for (const d of item.decisions) d.permission = local;
  }
  await add(...reread);
  assert.doesNotMatch(await other("what_holds"), /redraw maps/);
  assert.match(await own("what_holds"), /redraw maps/);
  const cursor = async () => /^Cursor: (.*)$/m.exec(await other("what_holds"))?.[1];
  const start = await cursor();
  await setAudience(record, { id: "open", decision: "preview", all: true });
  assert.match(await other("what_changed", { since: start }), /Run previews freely/);
  const opened = await cursor();
  await setAudience(record, { id: "close", decision: "preview", all: false });
  assert.match(await other("what_changed", { since: opened }), /NO LONGER HOLDS/);
  assert.doesNotMatch(await other("what_holds"), /Run previews freely/);
});

test("permissions end holds and replace prohibitions without merging local repeats", () => {
  const local = { all: false, sensitive: false };
  const view = standings([
    ...said("wait", 1, {
      text: "Wait for my OK before deploying.",
      lasts: "until",
      until: "Approval",
      holdsBack: true,
    }),
    ...said("deploy", 2, {
      text: "Yes, deploy.",
      lasts: "once",
      permission: local,
      ...does("ends", "wait", "yes"),
    }),
    ...said("ban", 3, { text: "Never run previews.", holdsBack: true }),
    ...said("allow", 4, {
      text: "Every session may run previews.",
      permission: { ...local, all: true },
      ...does("replaces", "ban", "yes"),
    }),
    ...said("legacy", 5, { text: "Ask before merging." }),
    ...said("merge", 6, {
      text: "Merge once checks pass.",
      permission: local,
      ...does("replaces", "legacy", "yes"),
    }),
    ...said(
      "repeat",
      7,
      { text: "Merge once checks pass.", permission: local, ...does("again", "merge", "yes") },
      { session: "b" },
    ),
  ]);
  assert.deepEqual(
    [...view].map(([id, one]) => [id, one.state]),
    [
      ["wait", "ended"],
      ["deploy", "once"],
      ["ban", "replaced"],
      ["allow", "holds"],
      ["legacy", "replaced"],
      ["merge", "holds"],
      ["repeat", "holds"],
    ],
  );
});
