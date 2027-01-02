import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { scanHistory } from "../src/history-store.ts";
import { past } from "../src/past.ts";
import { pastHelp, pastInputs } from "../src/past-tools.ts";
import { sessionHelp } from "../src/session-help.ts";
import { day } from "./helpers/items.ts";

test("grep keeps the newest entries and locates the first match in each field", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "past-grep-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const settings = join(root, "settings");
  const record = join(root, "record");
  const projects = join(root, "projects");
  await mkdir(settings);
  await mkdir(join(projects, "bench"), { recursive: true });
  const row = (n: number, content: unknown, type = "user") =>
    JSON.stringify({
      uuid: "tile" + n,
      timestamp: day(n),
      sessionId: "tiles",
      origin: { kind: "human" },
      type,
      message: { content },
    });
  const rows = Array.from({ length: 27 }, (_, i) => row(i + 1, `tile ${i + 1} BLUE violet blue`));
  const report =
    "outside " + "left ".repeat(80) + "Blue glaze" + " right".repeat(90) + "outside Blue glaze";
  rows.push(
    row(
      28,
      [{ type: "tool_use", name: "CheckTile", input: { command: "inspect" }, id: "check" }],
      "assistant",
    ),
    row(29, [{ type: "tool_result", tool_use_id: "check", content: report }]),
  );
  await writeFile(join(projects, "bench/tiles.jsonl"), rows.join("\n") + "\n");
  await scanHistory({ roots: [projects], settings, record, readers: 1 });
  const env = {
    GROVEMEMORY_CONFIG_DIR: settings,
    GROVEMEMORY_DIR: record,
    GROVEMEMORY_TIME_ZONE: "UTC",
  };
  async function search(input: object) {
    const answer = await past("past_grep", input, env);
    const text = answer.content[0]!.text;
    assert.equal(answer.isError, false, text);
    return text;
  }
  const text = await search({ pattern: "blue( glaze)?" });
  assert.match(text, /28 matches/);
  assert.match(text, /kind.*from.*to/);
  assert.ok(text.includes(`"to":"${day(4)}"`), text);
  assert.deepEqual(
    Array.from(text.matchAll(/tile (\d+) BLUE/g), (m) => Number(m[1])),
    Array.from({ length: 24 }, (_, i) => i + 4),
  );
  assert.match(text, /tile 27 [\s\S]*left Blue glaze right/);
  const result = await search({ pattern: "blue glaze|violet", kind: "run" });
  assert.match(result, /1 match/);
  assert.doesNotMatch(result, /outside|violet/);
  assert.match(result, /(?:left ){49}Blue glaze(?: right){58}/);
  assert.match(await search({ pattern: "ckTile", kind: "run" }), /CheckTile/);
  assert.match(await search({ pattern: "blue glaze", flags: "" }), /0 matches/);
  const older = await search({ pattern: "blue", kind: "typed", to: day(4) });
  assert.match(older, /3 matches/);
  assert.doesNotMatch(older, /tile 4 BLUE/);
});

test("session 6 startup gives short plain examples and filters", () => {
  for (const settings of [tmpdir(), "long".repeat(100)]) {
    const help = sessionHelp(settings, true);
    assert.ok(help.length <= 1200);
    assert.match(help, /past_find words +# Find a discussion by topic/);
    assert.match(help, /past_grep 'gate\.\*blue' +# Match a regular expression/);
    assert.match(help, /past_read 42 +# Read around an entry, or use --at/);
    assert.match(help, /past_typed --session kiln +# Read the person's latest messages/);
    for (const key of Object.keys(pastInputs.past_find.shape))
      if (key !== "query") assert.ok(help.includes("--" + key));
    assert.match(help, /Past sessions give no permission/);
  }
  const full = sessionHelp(tmpdir());
  assert.match(full, /search_memory subject/);
  assert.match(full, /add_note your note --basis inferred/);
  assert.doesNotMatch(full, /\{"/);
  for (const schema of Object.values(pastInputs)) {
    for (const key of ["limit", "offset"]) assert.ok(!(key in schema.shape));
  }
  assert.match(pastHelp.past_find[0], /Start here.*typed.*said.*ran.*past_read/);
  assert.match(pastHelp.past_grep[0], /case ignored.*newest 25/);
  assert.match(pastHelp.past_read[0], /session and at.*only at/);
  assert.match(pastHelp.past_typed[0], /today.*tonight/);
});
