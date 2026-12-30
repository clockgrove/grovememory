import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { home } from "./helpers/setup.ts";

const rule = 'prefix_rule(pattern = ["grovememory", "session"], decision = "allow")';
const first = "invented\nnow\n2.5\n";
async function fixture(t: TestContext) {
  const h = await home(t, false);
  const codex = join(h.root, "custom-home");
  Object.assign(h.env, { CODEX_HOME: codex });
  await mkdir(join(codex, "sessions"), { recursive: true });
  const rules = join(codex, "rules");
  return { ...h, codex, rules, file: join(rules, "grovememory.rules") };
}

test("entry 4 shows the exact rule before asking and defaults to no", async (t) => {
  const h = await fixture(t);
  const output = h.setup(first + "\n");
  assert.ok(output.includes(rule));
  assert.ok(output.indexOf(rule) < output.indexOf("May connected sessions"));
  assert.match(output, /outside the sandbox without asking each time\? \[y\/N\]/);
  assert.ok(!existsSync(h.file));
  h.setup("no\n");
  assert.ok(!existsSync(h.file));
});

test("entry 5 yes adds only the session prefix once", async (t) => {
  const h = await fixture(t);
  await mkdir(h.rules);
  const other = join(h.rules, "other.rules");
  await writeFile(other, "# keep\n");
  h.setup(first + "yes\n");
  assert.deepEqual((await readdir(h.rules)).sort(), ["grovememory.rules", "other.rules"]);
  assert.equal(await readFile(h.file, "utf8"), "# Managed by GroveMemory\n" + rule + "\n");
  const before = await stat(h.file);
  assert.doesNotMatch(h.setup(), /May connected sessions/);
  assert.equal((await stat(h.file)).mtimeMs, before.mtimeMs);
  assert.equal(await readFile(other, "utf8"), "# keep\n");
});

test("entry 6 uninstall removes only the unchanged managed file", async (t) => {
  const h = await fixture(t);
  h.setup(first + "y\n");
  assert.ok(existsSync(h.file));
  const other = join(h.rules, "other.rules");
  await writeFile(other, "# keep\n");
  assert.doesNotMatch(h.cli(["uninstall"]), /rules file/);
  assert.ok(!existsSync(h.file));
  assert.equal(await readFile(other, "utf8"), "# keep\n");
  assert.ok(!existsSync(join(h.codex, "hooks.json")));
  await writeFile(h.file, "# mine\n");
  h.setup("yes\n");
  assert.match(
    h.cli(["uninstall"]),
    /What remains:[\s\S]*rules file.*: rm -i -- .*grovememory\.rules'/,
  );
  assert.equal(await readFile(h.file, "utf8"), "# mine\n");
});

test("entry 7 checks rule presence and each managed hook's current approval without editing Codex", async (t) => {
  const h = await fixture(t);
  const file = join(h.codex, "hooks.json");
  const config = join(h.codex, "config.toml");
  await writeFile(
    file,
    JSON.stringify({
      hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "echo keep" }] }] },
    }),
  );
  h.setup(first + "no\n");
  const check = () => h.setup("", 0, true);
  const missing = check();
  assert.match(missing, /Codex session rule: absent/);
  assert.match(missing, /Codex has not trusted.*GroveMemory hooks/);
  assert.match(missing, /Open \/hooks in Codex/);
  assert.match(missing, /Ready, but not in Codex until you trust the hooks there\./);
  assert.ok(!existsSync(config));
  h.setup("yes\n");
  const { command } = JSON.parse(await readFile(file, "utf8")).hooks.SessionStart[0].hooks[0];
  const state = ["session_start:0", "user_prompt_submit:0", "post_tool_use:1"]
    .map((position) => {
      const event = position.split(":")[0];
      const json = `{"event_name":"${event}","hooks":[{"additionalContextLimit":0,"async":false,"command":${JSON.stringify(command)},"timeout":15,"type":"command"}]}`;
      const hash = createHash("sha256").update(json).digest("hex");
      return `[hooks.state."${file}:${position}:0"]\ntrusted_hash = "sha256:${hash}"\n`;
    })
    .join("");
  await writeFile(config, state.replace("post_tool_use:1", "post_tool_use:0"));
  assert.match(check(), /Codex has not trusted/);
  await writeFile(config, state);
  const trusted = check();
  assert.match(trusted, /Codex session rule: installed/);
  assert.match(trusted, /Codex trusts the GroveMemory hooks/);
  assert.match(trusted, /Ready\. Run/);
  assert.equal(await readFile(config, "utf8"), state);
});
