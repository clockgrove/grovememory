import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";

const read = (file: string) => readFileSync(file, "utf8");

test("plugin evals cover all skills and near misses with real commands and references", () => {
  const skills = readdirSync("skills").sort();
  const help = execFileSync(process.execPath, ["src/grovememory.ts", "--help"], {
    encoding: "utf8",
  });
  const docs = new Map<string, string>();
  for (const name of skills) {
    const folder = join("skills", name);
    const skill = read(join(folder, "SKILL.md"));
    assert.equal(parse(skill.split("---")[1]!).name, name);
    assert.match(skill, /\]\(reference\.md\)/);
    const reference = read(join(folder, "reference.md"));
    assert.doesNotMatch(reference, /\]\(.*\.md\)/);
    docs.set(name, skill + reference);
  }

  const cases = readdirSync("evals", { recursive: true, encoding: "utf8" }).filter((path) =>
    path.endsWith("/case.yaml"),
  );
  const loaded = new Set<string>();
  const skipped: string[] = [];
  for (const path of cases) {
    const { name, schema_version, execution, graders } = parse(read(join("evals", path)));
    assert.equal(path, name + "/case.yaml");
    assert.equal(schema_version, "1.0");
    assert.ok(execution.prompt.trim());
    assert.deepEqual(execution.allowed_tools, ["Read", "Skill"]);
    const [load, ...answers] = graders;
    if (name.startsWith("task-") || name === "hold" || name === "order") {
      assert.equal(load.type, "regex");
      continue;
    }
    assert.equal(load.type, "tool_used");
    assert.equal(load.tool, "Skill");
    if (load.max === 0) {
      assert.deepEqual(load, { name: "skip", type: "tool_used", tool: "Skill", min: 0, max: 0 });
      skipped.push(name);
      continue;
    }
    assert.equal(load.min, 1);
    const matches = skills.filter((skill) =>
      new RegExp(load.input_match).test(JSON.stringify({ skill: "grovememory:" + skill })),
    );
    assert.equal(matches.length, 1, path);
    const skill = matches[0]!;
    loaded.add(skill);
    const guide = docs.get(skill)!;
    assert.ok(answers.length);
    for (const { type, pattern } of answers) {
      assert.equal(type, "regex");
      assert.ok(guide.includes(pattern), pattern);
      const [program, command, option] = pattern.split(" ");
      if (program === "grovememory") {
        const line = help.split("\n").find((line) => line.startsWith("  " + command + " "));
        assert.ok(line, pattern);
        if (option) assert.ok(line.includes(option), pattern);
      } else if (program === "npm") assert.equal(pattern, "npm install -g @clockgrove/grovememory");
      else
        assert.ok(
          read(
            ["dream_step", "hook_charge", "judged", "message_in", "told"].includes(program!)
              ? "src/usage.ts"
              : "src/mcp.ts",
          ).includes('"' + program + '"'),
          pattern,
        );
    }
  }
  assert.deepEqual([...loaded].sort(), skills);
  for (const name of ["documents", "facts", "notes"]) assert.ok(skipped.includes(name));
  for (const name of ["connect", "doctor", "remove", "setup", "use"]) {
    assert.ok(cases.includes(name + "/case.yaml"));
    assert.ok(!skipped.includes(name));
  }
});
