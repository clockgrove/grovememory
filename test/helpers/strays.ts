import type { Storage } from "../../src/storage.ts";

export async function strays(files: Storage) {
  for (const name of [".DS_Store", "memo.md~", "memo (conflicted copy).md", "empty.md"]) {
    await files.create(`items/2031-06-01/${name}`, name === "empty.md" ? "" : "private stray text");
  }
}
