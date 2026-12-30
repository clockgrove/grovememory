/** Copies an image between two registries on this machine, and sends it with regctl itself. */
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type TestContext, test } from "node:test";
import { copyImage, hasImage, regctl } from "../../scripts/image.ts";
import { fakeRegistry } from "../helpers/registry.ts";

const MB = 1024 * 1024;

async function registries(t: TestContext) {
  const login = { username: "v1", password: "made-up" };
  const [theirs, ours] = await Promise.all([fakeRegistry(), fakeRegistry(login)]);
  const root = await mkdtemp(join(tmpdir(), "image-"));
  t.after(async () => {
    theirs.stop();
    ours.stop();
    await rm(root, { recursive: true });
  });
  const sizes = [3 * MB, 1000];
  const digest = theirs.make(sizes);
  const from = { registry: theirs.registry, name: "made/up", tag: "1.0.0", digest };
  const to = { ...from, registry: ours.registry, name: "account/copy" };
  const folder = join(root, "image");
  const said: string[] = [];
  const copy = () =>
    copyImage(from, to, async () => login, { folder, piece: MB, say: (line) => said.push(line) });
  return { theirs, ours, login, to, folder, said, copy };
}
/** Whether a folder or a file is there. */
const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

test("an image is downloaded, sent in pieces and deleted here, however often a connection breaks off", async (t) => {
  const { theirs, ours, login, to, folder, said, copy } = await registries(t);
  assert.equal(await hasImage(to, login), false);
  theirs.breaks.reads = 8;
  ours.breaks.pieces = 1;
  await copy();
  assert.deepEqual([theirs.breaks.reads, ours.breaks.pieces], [0, 0]);
  assert.equal(await hasImage(to, login), true);
  assert.deepEqual(new Set(ours.blobs.keys()), new Set(theirs.blobs.keys()));
  // The layer in pieces was begun once.
  assert.equal(ours.asked.filter((one) => one === "POST blobs/uploads").length, 3);
  assert.equal(await isThere(folder), false);
  // How far both are is said on the way.
  for (const did of ["Downloaded", "Sent"])
    assert.ok(said.filter((line) => line.startsWith(did)).length > 1, did);

  // Another image with the same tag is not taken for it.
  assert.equal(await hasImage({ ...to, digest: `sha256:${"0".repeat(64)}` }, login), false);
});

test("after a stop it goes on with what is here, and sends only what is not there yet", async (t) => {
  const { theirs, ours, said, copy, folder } = await registries(t);
  const [large] = [...theirs.blobs].sort(([, a], [, b]) => b.length - a.length);
  assert.ok(large);
  const files = join(folder, "blobs/sha256");
  await mkdir(files, { recursive: true });
  const name = large[0].replace("sha256:", "");
  await writeFile(join(files, `${name}.part`), large[1].subarray(0, 2 * MB));
  ours.blobs.set(...large);
  await copy();
  const rest = [...theirs.blobs.values()].reduce((sum, { length }) => sum + length, 0) - 2 * MB;
  assert.equal(theirs.given.bytes, rest);
  assert.equal(ours.asked.filter((one) => one === "POST blobs/uploads").length, 2);
  assert.match(said[0] ?? "", /has 3 MB\. 1 MB .* 0 MB sent/);
});

test("a file that is not the image's is neither sent nor kept", async (t) => {
  const { theirs, ours, copy, folder } = await registries(t);
  const [large] = [...theirs.blobs].sort(([, a], [, b]) => b.length - a.length);
  assert.ok(large);
  theirs.blobs.set(large[0], Buffer.alloc(large[1].length));
  await assert.rejects(copy(), /not the image/);
  assert.equal(ours.blobs.size, 0);
  const left = await readdir(join(folder, "blobs/sha256"));
  assert.ok(!left.some((name) => name.startsWith(large[0].replace("sha256:", ""))));
});

test("a program with another checksum is not run, whether it was there or is downloaded", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "regctl-"));
  t.after(() => rm(folder, { recursive: true }));
  const file = join(folder, basename(await regctl()));
  await writeFile(file, "#!/bin/sh\n");
  await chmod(file, 0o700);
  await assert.rejects(regctl(folder, { fetch: async () => new Response("another") }));
  assert.deepEqual(await readdir(folder), [basename(file)]);
});
