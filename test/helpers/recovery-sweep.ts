import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { MemoryRecord } from "../../src/record.ts";
import { LocalFolder } from "../../src/storage.ts";
import { day } from "./items.ts";
import { operations } from "./recover.ts";
import { testRedactor } from "./redactor.ts";

class Interrupted extends LocalFolder {
  writes = 0;
  failAt = Infinity;
  readonly failure = Object.assign(new Error("Storage stopped"), { syscall: "write" });
  check() {
    if (++this.writes === this.failAt) throw this.failure;
  }
  override async create(path: string, text: string) {
    this.check();
    return super.create(path, text);
  }
  override async replace(path: string, text: string) {
    this.check();
    return super.replace(path, text);
  }
  override async append(path: string, text: string) {
    this.check();
    return super.append(path, text);
  }
  override async remove(path: string) {
    this.check();
    return super.remove(path);
  }
}

export async function checkRecovery(
  t: TestContext,
  resume: (folder: string, operation: keyof typeof operations) => Promise<void>,
) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(day(3)) });
  const root = await mkdtemp(join(tmpdir(), "recover-"));
  t.after(() => rm(root, { recursive: true }));
  for (const operation of ["save", "correct", "erase"] as const) {
    const run = async (n: number) => {
      const folder = join(root, operation, String(n));
      const open = () => new MemoryRecord(new LocalFolder(folder), testRedactor());
      const seed = open();
      await seed.add({ id: "m1", kind: "message", session: "a", text: "green", saidAt: day(1) });
      await seed.add({
        id: "keep",
        kind: "note",
        session: "a",
        text: "Leave the roof alone.",
        basis: "inferred",
        saidAt: day(2),
      });
      if (operation !== "save") await operations.save(seed);
      if (operation === "erase") await operations.correct(seed);
      const storage = new Interrupted(folder);
      const record = new MemoryRecord(storage, testRedactor());
      if (n === 0) await operations[operation](record);
      else {
        storage.failAt = n;
        await assert.rejects(operations[operation](record), (error) => error === storage.failure);
        await resume(folder, operation);
      }
      const fresh = open();
      return { writes: storage.writes, items: await fresh.items(), erased: await fresh.erased() };
    };
    const expected = await run(0);
    assert.ok(expected.writes > 0);
    const saved = ["m1", "m1-first", "m1-first-d1", "m1-first-d2"];
    if (operation !== "save") saved.push("tap");
    assert.deepEqual(
      expected.items.map((item) => item.id).sort(),
      operation === "erase" ? ["keep"] : ["keep", ...saved],
    );
    assert.deepEqual(expected.erased, operation === "erase" ? saved : []);
    for (let n = 1; n <= expected.writes; n++) {
      const actual = await run(n);
      assert.deepEqual(
        actual,
        { ...expected, writes: n },
        `${operation} interrupted at write ${n}`,
      );
    }
  }
}
