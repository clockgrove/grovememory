import assert from "node:assert/strict";
import {
  appendFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { watchLogs } from "../src/watch.ts";

test("a watch hears of logs that grow, also of a session that is new and from another device", async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "watch-")));
  let [wanted, heard] = ["", Promise.withResolvers<void>()];
  const end = watchLogs(
    [folder],
    (path) => {
      if (path === wanted) heard.resolve();
    },
    heard.reject,
  );
  t.after(async () => {
    end();
    await rm(folder, { recursive: true });
  });
  const grow = async (path: string) => {
    [wanted, heard] = [path, Promise.withResolvers<void>()];
    await appendFile(path, "{}\n");
    await heard.promise;
  };
  await grow(join(folder, "a.jsonl"));
  const remote = join(folder, "b", "remote-control");
  await mkdir(remote, { recursive: true });
  for (const _ of ["new", "grown"]) await grow(join(remote, "b.jsonl"));
});

test("a watch of many projects hears of a new one and of a message in another at that moment", async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "watch-")));
  const log = (project: string) => join(folder, project, "nest.jsonl");
  const add = async (project: string) => {
    await mkdir(join(folder, project));
    await writeFile(log(project), "{}\n");
  };
  const old = Array.from({ length: 40 }, (_, n) => "shed-" + n);
  await Promise.all(old.map(add));
  const waiting = new Map<string, () => void>();
  const heard = (path: string) => new Promise<void>((resolve) => waiting.set(path, resolve));
  const failed = Promise.withResolvers<never>();
  const end = watchLogs(
    [join(folder, "*")],
    (path) => {
      if (path) waiting.get(path)?.();
    },
    failed.reject,
  );
  t.after(async () => {
    end();
    await rm(folder, { recursive: true });
  });
  for (const project of old) {
    const both = Promise.all([heard(log("new-" + project)), heard(log(project))]);
    await add("new-" + project);
    await appendFile(log(project), "{}\n");
    await Promise.race([both, failed.promise]);
  }
});

test("a watch hears of a project that moved away and left a link", async (t) => {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "watch-")));
  const [root, shed, moved] = ["projects", "projects/shed", "moved"].map((name) =>
    join(folder, name),
  ) as [string, string, string];
  await mkdir(shed, { recursive: true });
  await writeFile(join(shed, "nest.jsonl"), "{}\n");
  let heard = 0;
  const failed = Promise.withResolvers<never>();
  const end = watchLogs(
    [join(root, "*")],
    (path) => {
      if (path === join(shed, "nest.jsonl")) heard++;
    },
    failed.reject,
  );
  t.after(async () => {
    end();
    await rm(folder, { recursive: true });
  });
  await rename(shed, moved);
  await symlink(moved, shed);
  // The move itself brings nothing to read, and the watch of the new place can take a moment.
  const grow = t.waitFor(
    async () => {
      const before = heard;
      await appendFile(join(moved, "nest.jsonl"), "{}\n");
      await setTimeout(200);
      assert.ok(heard > before);
    },
    { timeout: 20_000 },
  );
  await Promise.race([grow, failed.promise]);
});
