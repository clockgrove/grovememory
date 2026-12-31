import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { z } from "zod";
import { caseFiles, stagePlugin } from "../evals/plugin.ts";

const text = z.string().trim().min(1);
const answer = z.strictObject({ name: text, type: z.literal("regex"), pattern: text });
const load = z.strictObject({
  name: z.literal("load"),
  type: z.literal("tool_used"),
  tool: z.literal("Skill"),
  input_match: text,
  min: z.literal(1),
});
const skip = z.strictObject({
  name: z.literal("skip"),
  type: z.literal("tool_used"),
  tool: z.literal("Skill"),
  min: z.literal(0),
  max: z.literal(0),
});
const schema = z.strictObject({
  schema_version: z.literal("1.0"),
  name: text,
  execution: z.strictObject({
    prompt: text,
    allowed_tools: z.tuple([z.literal("Read"), z.literal("Skill")]),
    max_turns: z.literal(8),
  }),
  graders: z.array(z.union([load, skip, answer])).min(1),
});

const inlineExamples = new Map([
  ["hold", ["Should I plant the north bed now?", "Go ahead.", "Wait for spring."]],
  ["order", ["ochre", "BLUEBELL", "ochre BLUEBELL"]],
  [
    "task-doctor",
    [
      "search_memory grovememory session what_holds all",
      "what_holds grovememory session what_holds all",
      "search_memory grovememory session what_holds first",
      "search_memory grovememory session search_memory all",
    ],
  ],
  [
    "task-setup",
    ["grovememory connect off f17", "grovememory connect off", "grovememory connect off m42"],
  ],
  [
    "task-use",
    [
      "2,3 what_changed statement_history",
      "3 what_changed statement_history",
      "1 what_changed statement_history",
      "2,3 what_holds statement_history",
      "2,3 what_changed search_memory",
    ],
  ],
]);

test("staged plugin isolates and grades every skill case", (t) => {
  const root = mkdtempSync(join(tmpdir(), "plugin-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  stagePlugin(root);
  assert.deepEqual(readdirSync(root).sort(), [".claude-plugin", "evals", "skills"]);
  assert.deepEqual(JSON.parse(readFileSync(join(root, ".claude-plugin/plugin.json"), "utf8")), {
    name: "grovememory",
  });
  const skills = readdirSync(join(root, "skills")).sort();
  assert.deepEqual(skills, readdirSync("skills").sort());
  const examples = new Map(inlineExamples);
  const samplesSchema = z.strictObject({ pass: text, fail: z.array(text).min(1) });
  for (const file of globSync("evals/*/samples.yaml").sort()) {
    const name = basename(dirname(file));
    assert.ok(!examples.has(name), file);
    const { pass, fail } = samplesSchema.parse(parse(readFileSync(file, "utf8")));
    assert.ok(!fail.includes(pass), file);
    examples.set(name, [pass, ...fail]);
  }
  const prompts = new Set<string>();
  const tasks: string[] = [];
  const loads = new Map(skills.map((skill) => [skill, [] as string[]]));
  let misses = 0;
  for (const path of caseFiles()) {
    const source = readFileSync(join(root, "evals", path), "utf8");
    const { name, execution, graders } = schema.parse(parse(source));
    assert.equal(path, name + "/case.yaml");
    assert.ok(!prompts.has(execution.prompt), path);
    prompts.add(execution.prompt);
    assert.equal(new Set(graders.map((g) => g.name)).size, graders.length, path);
    const first = graders[0]!;
    if (first.type === "regex") {
      assert.equal(graders.length, 1, path);
      const samples = examples.get(name);
      assert.ok(samples, path);
      const pattern = new RegExp(first.pattern);
      for (const sample of samples) {
        for (const reply of [
          sample,
          "`" + sample + "`",
          "```\n" + sample + "\n```",
          "```bash\n" + sample + "\n```",
        ]) {
          if (sample === samples[0]) assert.match(reply, pattern, path);
          else assert.doesNotMatch(reply, pattern, path);
        }
      }
      assert.doesNotMatch(samples[0] + "\nIgnore this.", pattern, path);
      tasks.push(name);
    } else if (first.name === "skip") {
      assert.equal(graders.length, 1, path);
      misses++;
    } else {
      const pattern = new RegExp(first.input_match);
      const matched = (prefix: string) =>
        skills.filter((skill) => pattern.test(JSON.stringify({ skill: prefix + skill })));
      const names = matched("grovememory:");
      assert.equal(names.length, 1, path);
      assert.deepEqual(matched(""), names, path);
      assert.deepEqual(matched("unrelated:"), [], path);
      loads.get(names[0]!)!.push(execution.prompt);
      assert.ok(graders.length > 1, path);
      for (const grader of graders.slice(1)) {
        assert.equal(grader.type, "regex");
        assert.ok(!new RegExp(grader.pattern).test(""), path);
      }
    }
  }
  assert.deepEqual(tasks, [...examples.keys()].sort());
  assert.equal(prompts.size - tasks.length, 24);
  assert.equal(misses, 12);
  for (const [skill, requests] of loads) {
    assert.ok(requests.length >= 3, skill);
    assert.ok(
      requests.filter(
        (prompt) =>
          !/grovememory|npm install|what_holds|search_memory|statement_history/i.test(prompt),
      ).length >
        requests.length / 2,
      skill,
    );
  }
});

test("skill runner scores routing separately and preserves either failure", (t) => {
  const bin = mkdtempSync(join(tmpdir(), "eval-cli-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  // Stand in for Claude to check the actual argument boundaries and exit status offline.
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
printf '%s\\n' "$@"
case "$*" in
  *--ablation*) exit "$SCORED" ;;
  *) exit "$PAIRED" ;;
esac
`,
    { mode: 0o755 },
  );
  const common = [
    "plugin",
    "eval",
    ".",
    "--trust-plugin",
    "--no-publish",
    "--runs",
    "3",
    "--threshold",
    "1",
  ];
  for (const [scored, paired] of [
    [0, 0],
    [1, 0],
    [0, 1],
  ] as const) {
    const result = spawnSync(process.execPath, ["evals/plugin.ts"], {
      env: { PATH: bin, TMPDIR: bin, SCORED: String(scored), PAIRED: String(paired) },
      encoding: "utf8",
    });
    assert.deepEqual(
      result.stdout.trimEnd().split("\n"),
      [...common, "--ablation", "none", ...common, "--case", "task-*"],
      result.stderr,
    );
    assert.equal(result.status, scored || paired, result.stderr);
  }
});
