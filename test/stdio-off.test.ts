import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { switches } from "../src/connect.ts";

test("stdio checks the global and session switches on each call before reading or saving", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "stdio-"));
  t.after(() => rm(root, { recursive: true }));
  const quiet = { content: [{ type: "text", text: "GroveMemory is off. Go by your own notes." }] };
  const note = {
    name: "add_note",
    arguments: { text: "Paint the gate.", basis: "inferred", session: "gate" },
  };
  for (const session of ["", "gate"]) {
    const settings = await mkdtemp(join(root, "settings-"));
    const flag = join(settings, "off");
    await writeFile(flag, "");
    const client = new Client({ name: "test", version: "1" });
    try {
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [join(import.meta.dirname, "../src/stdio.ts")],
          env: {
            GROVEMEMORY_CONFIG_DIR: settings,
            GROVEMEMORY_DIR: join(settings, "record"),
            GROVEMEMORY_USAGE_DIR: join(settings, "usage"),
            CLAUDE_CODE_SESSION_ID: session,
          },
        }),
      );
      const read = () => client.callTool({ name: "what_holds", arguments: {} });
      assert.deepEqual(await read(), quiet);
      assert.deepEqual(await client.callTool(note), quiet);
      assert.deepEqual(await readdir(settings), ["off"]);
      await rm(flag);
      assert.match(JSON.stringify(await read()), /View: every project/);
      await writeFile(flag, "");
      assert.deepEqual(await read(), quiet);
      if (session) {
        await rm(flag);
        await (await switches(settings)).apply([{ id: session, on: false, revision: "1" }], 1);
        assert.deepEqual(await client.callTool(note), quiet);
      }
    } finally {
      await client.close();
    }
  }
});
