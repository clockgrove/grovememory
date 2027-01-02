import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { piExtension } from "../src/pi-setup.ts";
import { scanHistory } from "../src/history-store.ts";
import { home } from "./helpers/setup.ts";

test("Pi alone gets search instructions and marks unattended inputs without changing settings", async (t) => {
  const h = await home(t, false);
  const agent = join(h.root, ".pi", "agent");
  const settings = join(agent, "settings.json");
  const extensions = join(agent, "extensions");
  const installed = join(extensions, "grovememory.ts");
  const other = join(extensions, "local.ts");
  await mkdir(extensions, { recursive: true });
  const config = '{"sessionDir":"~/kiln","theme":"indigo"}\n';
  await writeFile(settings, config);
  await writeFile(other, "// local");
  const setup = ["setup", "--search-only", "--no-rerank"];
  assert.match(h.cli(setup), /Pi search extension OK/);
  assert.match(h.cli(setup), /Pi search extension OK/);
  assert.match(h.cli(["setup", "--check"]), /Pi search extension OK/);

  Object.assign(h.env, { PI_SESSION_ID: "leaf" });
  const folder = join(h.root, "kiln", "--glaze--");
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, "2031-01-01_leaf.jsonl"),
    JSON.stringify({
      type: "session",
      version: 3,
      id: "leaf",
      cwd: "/glaze",
      timestamp: "2031-01-01T00:00:00Z",
      parentSession: "/kiln/2030-01-01_bud.jsonl",
    }) + "\n",
  );
  await writeFile(
    join(folder, "2031-02-01_seed.jsonl"),
    JSON.stringify({
      type: "session",
      version: 3,
      id: "seed",
      cwd: "/glaze",
      timestamp: "2031-02-01T00:00:00Z",
    }) +
      "\n" +
      JSON.stringify({
        type: "message",
        id: "a",
        parentId: null,
        timestamp: "2031-02-01T00:00:01Z",
        message: { role: "user", content: "try ochre" },
      }) +
      "\n",
  );
  await scanHistory({
    settings: h.settings,
    record: h.env.GROVEMEMORY_DIR,
    roots: [join(h.root, "kiln")],
    readers: 1,
    decisionsSince: false,
  });
  h.cli(["connect", "off", "bud"]);
  assert.match(h.cli(["session", "past_typed"], 1), /not connected.*Pi/);
  h.cli(["connect", "on"]);
  assert.match(h.cli(["session", "what_holds"], 1), /Pi has search only/);
  assert.match(h.cli(["session", "past_typed", "--harness", "pi"]), /pi "try ochre"/);
  await writeFile(join(h.root, "kiln", "later.jsonl"), '{"type":"session","version":4}\n');
  assert.match(h.cli(["setup", "--check"], 1), /Skipping unknown Pi session format: .*later.jsonl/);
  const load = (await import(pathToFileURL(installed).href)).default;
  type Handler = (event: Record<string, string>, ctx: { mode: string }) => { systemPrompt: string };
  const handlers = new Map<string, Handler>();
  const entries: unknown[] = [];
  load({
    on: (event: string, handler: Handler) => handlers.set(event, handler),
    appendEntry: (customType: string, data: unknown) => entries.push({ customType, data }),
  });
  const start = handlers.get("before_agent_start")!;
  const input = handlers.get("input")!;
  input({ source: "interactive" }, { mode: "tui" });
  const { systemPrompt } = start({ systemPrompt: "Keep this." }, { mode: "tui" });
  assert.ok(systemPrompt.startsWith("Keep this.\n\n"));
  for (const tool of ["past_find", "past_grep", "past_read", "past_typed"])
    assert.ok(systemPrompt.includes("grovememory session " + tool));
  assert.doesNotMatch(systemPrompt, /what_holds|add_note|search_memory/);
  input({ source: "interactive" }, { mode: "rpc" });
  start({ systemPrompt: "Keep this." }, { mode: "rpc" });
  assert.deepEqual(entries, []);
  input({ source: "extension" }, { mode: "tui" });
  for (const mode of ["print", "json"]) start({ systemPrompt: "Keep this." }, { mode });
  assert.deepEqual(entries, [
    { customType: "grovememory-unattended", data: { mode: "tui", source: "extension" } },
    { customType: "grovememory-unattended", data: { mode: "print" } },
    { customType: "grovememory-unattended", data: { mode: "json" } },
  ]);
  h.cli(["uninstall"]);
  assert.equal(existsSync(installed), false);
  assert.equal(await readFile(settings, "utf8"), config);
  assert.equal(await readFile(other, "utf8"), "// local");
});

test("Pi from PATH uses the configured agent directory and leaves edited extensions alone", async (t) => {
  const h = await home(t, false);
  const agent = join(h.root, "pottery");
  Object.assign(h.env, { PI_CODING_AGENT_DIR: agent });
  await writeFile(join(h.root, "pi"), '#!/bin/sh\ntest "$1" = --version\n', { mode: 0o700 });
  const installed = join(agent, "extensions", "grovememory.ts");
  const setup = ["setup", "--search-only", "--no-rerank"];
  assert.match(h.cli(setup), /Pi search extension OK/);
  await writeFile(installed, "// mine");
  assert.match(h.cli(["setup", "--check"], 1), /Pi search extension is missing or invalid/);
  assert.match(h.cli(setup, 1), /Leaving an existing or edited Pi extension alone/);
  h.cli(["uninstall"]);
  assert.equal(await readFile(installed, "utf8"), "// mine");
});

test("Pi extension upgrades and uninstalls across settings folders and preserves edits", async (t) => {
  const h = await home(t, false);
  const old = process.env;
  const agent = join(h.root, "agent");
  process.env = { ...old, PI_CODING_AGENT_DIR: agent };
  t.after(() => {
    process.env = old;
  });
  const path = join(agent, "extensions", "grovememory.ts");
  const other = join(h.root, "other");
  await piExtension("install", h.settings);
  assert.equal(await piExtension("check", other), false);
  await piExtension("install", other);
  assert.equal(await piExtension("check", other), true);
  const generated = await readFile(path, "utf8");
  assert.equal(await piExtension("remove", h.settings), true);
  assert.equal(existsSync(path), false);
  const legacy = generated
    .split("// grovememory sha256 ")[0]!
    .replace('(ctx.mode === "tui" || ctx.mode === "rpc")', 'ctx.mode === "tui"')
    .replace('ctx.mode === "print" || ctx.mode === "json"', 'ctx.mode !== "tui"')
    .replace("Pi has search only.", "Earlier help.");
  await writeFile(path, legacy);
  await piExtension("install", h.settings);
  assert.equal(await piExtension("check", h.settings), true);
  await writeFile(path, generated + "// local\n");
  assert.equal(await piExtension("remove", other), false);
  await assert.rejects(piExtension("install", other), /edited/);
  assert.equal(await readFile(path, "utf8"), generated + "// local\n");
});

test("Pi shell lets nested decision agents use their own sessions", async (t) => {
  const h = await home(t, false);
  Object.assign(h.env, { PI_SESSION_ID: "outer" });
  for (const [variable, name] of [
    ["CLAUDE_CODE_SESSION_ID", "Claude Code"],
    ["CODEX_THREAD_ID", "Codex"],
    ["COPILOT_AGENT_SESSION_ID", "GitHub Copilot CLI"],
  ] as const) {
    Object.assign(h.env, { [variable]: "inner" });
    assert.ok(h.cli(["session", "what_holds"], 1).includes("on in " + name + "."));
    Reflect.deleteProperty(h.env, variable);
  }
});
