import { randomUUID } from "node:crypto";
import { chmod, link, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

// Node disables fsync under --permission. Still close the draft before publishing it.
const canSync = process.permission === undefined;

interface Options {
  drafts?: string;
  mode?: number;
  /** Apply permissions after writing a private draft, independent of umask. */
  exactMode?: number;
}

/** The hook publishes only after delivery. Its session lock protects a reusable draft name. */
export async function draftOf(
  target: string,
  data: string | Uint8Array,
  {
    drafts = dirname(target),
    mode = 0o600,
    exactMode,
    deferred = false,
  }: Options & { deferred?: boolean } = {},
) {
  const draft = deferred ? `${target}.new` : join(drafts, `.${randomUUID()}.tmp`);
  const discard = () => rm(draft, { force: true });
  if (deferred) await discard();
  try {
    await writeFile(draft, data, {
      flag: "wx",
      mode: exactMode === undefined ? mode : 0o600,
      flush: canSync,
    });
    if (exactMode !== undefined) await chmod(draft, exactMode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") await discard();
    throw error;
  }
  return {
    replace: async () => {
      try {
        await rename(draft, target);
      } catch (error) {
        await discard();
        throw error;
      }
    },
    create: async () => {
      try {
        await link(draft, target);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw error;
      } finally {
        await discard();
      }
    },
  };
}

/** A resumed download already has its own verified draft. Keep it on failure for the next try. */
export async function writeWhole(
  target: string,
  data: string | Uint8Array | { part: string },
  options?: Options,
) {
  if (typeof data === "object" && "part" in data) {
    if (canSync) {
      const file = await open(data.part, "r+");
      try {
        await file.sync();
      } finally {
        await file.close();
      }
    }
    return rename(data.part, target);
  }
  await (await draftOf(target, data, options)).replace();
}
