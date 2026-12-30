/**
 * Copies the image of the search index's server from GitHub's registry to the account's own at
 * Cloudflare, which is where a Container is started from. It is downloaded here first, and regctl then
 * sends it, with no Docker: it is one program, of a fixed version and checksum, in a folder that only
 * this file looks in.
 */
import { writeWhole } from "../src/whole-file.ts";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { setTimeout as pause } from "node:timers/promises";
import { SetupError } from "../src/failure.ts";
import { type Account, ended, inTemporary, ROOT } from "./cloudflare.ts";

const cache = process.env.GROVEMEMORY_CACHE_DIR ?? join(ROOT, "node_modules/.cache/grovememory");

/** https://github.com/regclient/regclient/releases */
const REGCTL = "v0.12.0";
/** What each system's program is named, and its SHA-256. */
const PROGRAMS: Record<string, [name: string, sha256: string]> = {
  "linux-x64": [
    "regctl-linux-amd64",
    "5d29de7d03b04b50e03d7504bf57430d0d0cb434ffa126989b09960f1b0180e4",
  ],
  "linux-arm64": [
    "regctl-linux-arm64",
    "e9fff169d2e659241f04d385306d1c2bf057d2e0de607367c9f7506c9787014d",
  ],
  "darwin-x64": [
    "regctl-darwin-amd64",
    "fa22344ede1d3f7d9966362226eec99566cc91acec736f73250ae85023d46934",
  ],
  "darwin-arm64": [
    "regctl-darwin-arm64",
    "6001ea1a5e34eaf55bb23be2814e5c051faba4d490398b0ccf87558256edaf94",
  ],
};

/** The program's path. It is downloaded when it isn't there, and never run with another checksum. */
export async function regctl(
  folder = join(cache, `regctl-${REGCTL}`),
  { fetch = globalThis.fetch } = {},
): Promise<string> {
  const [name, sha256] = PROGRAMS[`${process.platform}-${process.arch}`] ?? [];
  if (!name) throw new SetupError("There is no regctl for this system. Use Linux or macOS.");
  const file = join(folder, name);
  const isRight = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex") === sha256;
  const has = await readFile(file).catch(() => undefined);
  if (has && isRight(has)) return file;
  const from = `https://github.com/regclient/regclient/releases/download/${REGCTL}/${name}`;
  const answer = await fetch(from);
  if (!answer.ok) throw new SetupError(`${from} answers ${answer.status}.`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  if (!isRight(bytes)) throw new SetupError(`${from} is not the program that it should be.`);
  await mkdir(folder, { recursive: true });
  await writeWhole(file, bytes, { mode: 0o700 });
  return file;
}

/** An image by its registry, its name there, its tag and its digest. */
export interface Image {
  registry: string;
  name: string;
  tag: string;
  digest: string;
}

/** The published image, as `groveindex/Dockerfile` names it. */
export async function publishedImage(): Promise<Image> {
  const file = await readFile(join(ROOT, "groveindex/Dockerfile"), "utf8");
  const [, registry, name, tag, digest] =
    /^FROM ([^/\s]+)\/(\S+):([\w.-]+)@(sha256:[0-9a-f]{64})$/m.exec(file) ?? [];
  if (!registry || !name || !tag || !digest)
    throw new SetupError("groveindex/Dockerfile doesn't name one image by its tag and digest.");
  return { registry, name, tag, digest };
}

export interface Login {
  username: string;
  password: string;
}
/** A registry on this machine has no certificate. */
const isHere = (registry: string) => registry.startsWith("127.0.0.1:");

const MANIFESTS =
  "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
/** Asks whether the registry has a manifest or a layer of this image. */
function has({ registry, name }: Image, what: string, login: Login) {
  const url = `${isHere(registry) ? "http" : "https"}://${registry}/v2/${name}/${what}`;
  const basic = Buffer.from(`${login.username}:${login.password}`).toString("base64");
  const headers = { Authorization: `Basic ${basic}`, Accept: MANIFESTS };
  return fetch(url, { method: "HEAD", headers });
}

/** Whether the registry has exactly this image under its tag. */
export async function hasImage(image: Image, login: Login) {
  const { registry, tag, digest } = image;
  const answer = await has(image, `manifests/${tag}`, login);
  if (answer.status === 404) return false;
  if (!answer.ok) throw new SetupError(`${registry} answers ${answer.status} for the image.`);
  return answer.headers.get("Docker-Content-Digest") === digest;
}

/** How often in a row a download may bring nothing before it is given up. The pause doubles. */
const TRIES = 5;

/** Asks a registry that lets anyone read, and gets the token that it wants from everyone. */
async function read(url: string, headers: Record<string, string> = {}): Promise<Response> {
  const answer = await fetch(url, { headers });
  const wanted = answer.headers.get("WWW-Authenticate") ?? "";
  if (answer.status !== 401 || headers.Authorization || !/^Bearer /i.test(wanted)) return answer;
  await answer.body?.cancel();
  const { realm = "", ...rest } = Object.fromEntries(
    [...wanted.matchAll(/(\w+)="([^"]*)"/g)].map(([, name = "", value = ""]) => [name, value]),
  );
  const { token } = (await (await fetch(`${realm}?${new URLSearchParams(rest)}`)).json()) as {
    token: string;
  };
  return read(url, { ...headers, Authorization: `Bearer ${token}` });
}

const digestOf = async (file: string) => {
  const hash = createHash("sha256");
  for await (const part of createReadStream(file)) hash.update(part);
  return `sha256:${hash.digest("hex")}`;
};
const sizeOf = (file: string) =>
  stat(file).then(
    ({ size }) => size,
    () => 0,
  );

interface Blob {
  digest: string;
  size: number;
}

/**
 * Downloads one file of an image, and goes on from what is there of it, also after a stop. regctl would
 * begin a layer again, and gives one up at the fifth break: GitHub breaks off every 10 minutes.
 */
async function download(
  url: string,
  { digest, size }: Blob,
  file: string,
  got: (n: number) => void,
) {
  if ((await sizeOf(file)) === size) return;
  const part = `${file}.part`;
  let error: unknown;
  for (let left = TRIES; left > 0 && (await sizeOf(part)) < size; ) {
    const has = await sizeOf(part);
    try {
      const answer = await read(url, { Range: `bytes=${has}-` });
      if (!answer.ok || !answer.body) throw new SetupError(`${url} answers ${answer.status}.`);
      const to = createWriteStream(part, { flags: answer.status === 206 ? "a" : "w" });
      const counted = async function* (body: AsyncIterable<Uint8Array>) {
        for await (const some of body) {
          yield some;
          got(some.length);
        }
      };
      await pipeline(answer.body, counted, to);
    } catch (failed) {
      error = failed;
    }
    if ((await sizeOf(part)) > has) left = TRIES;
    else await pause(1000 * 2 ** (TRIES - left--));
  }
  if ((await sizeOf(part)) < size)
    throw new SetupError(`The download of the image stopped: ${(error as Error)?.message}`);
  if ((await digestOf(part)) !== digest) {
    await rm(part);
    throw new SetupError("What was downloaded is not the image.");
  }
  await writeWhole(file, { part });
}

/** Says how far something is, each time that as much as a piece more is done. */
function progress(did: string, of: number, step: number, say: (line: string) => void) {
  let [done, said] = [0, 0];
  return (more: number) => {
    done = Math.min(done + more, of);
    if (done - said < step && (done < of || said === of)) return;
    said = done;
    say(`${did} ${inMB(done)} of ${inMB(of)} MB.`);
  };
}
const inMB = (bytes: number) => Math.round(bytes / 1e6).toLocaleString("en");

/**
 * What a layer is sent in. regctl sends a piece again when the connection broke off. Three layers go
 * at once, and it holds a piece of each in memory.
 */
const PIECE = 50 * 1024 * 1024;

/**
 * Copies an image by its digest. It is first downloaded to `folder`, as the registry that it comes from
 * does not wait for a slow line to the other. After a stop the next call goes on with what is there.
 * What the other registry has of it already is not sent again.
 */
export async function copyImage(
  from: Image,
  to: Image,
  login: () => Promise<Login>,
  {
    folder = join(cache, `image-${from.digest.slice(7)}`),
    piece = PIECE,
    say = console.log as (line: string) => void,
  } = {},
) {
  const program = await regctl();
  const source = `${isHere(from.registry) ? "http" : "https"}://${from.registry}/v2/${from.name}`;
  const blobs = join(folder, "blobs/sha256");
  const fileOf = (digest: string) => join(blobs, digest.replace("sha256:", ""));
  await mkdir(blobs, { recursive: true });

  const answer = await read(`${source}/manifests/${from.digest}`, { Accept: MANIFESTS });
  if (!answer.ok) throw new SetupError(`${from.registry} answers ${answer.status} for the image.`);
  const text = await answer.text();
  await writeWhole(fileOf(from.digest), text);
  if ((await digestOf(fileOf(from.digest))) !== from.digest)
    throw new SetupError(`${from.registry} gives another image.`);
  const { config, layers, mediaType } = JSON.parse(text) as Record<"config", Blob> & {
    layers: Blob[];
    mediaType: string;
  };
  const files = [config, ...layers];
  const sum = (sizes: number[]) => sizes.reduce((all, size) => all + size, 0);
  const whole = sum(files.map(({ size }) => size));
  const here = await Promise.all(
    files.map(async ({ digest }) =>
      Math.max(await sizeOf(fileOf(digest)), await sizeOf(`${fileOf(digest)}.part`)),
    ),
  );
  const first = await login();
  const missing = await Promise.all(
    files.map(async ({ digest, size }) =>
      (await has(to, `blobs/${digest}`, first)).ok ? 0 : size,
    ),
  );
  const [down, up] = [whole - sum(here), sum(missing)];
  say(
    `The image has ${inMB(whole)} MB. ${inMB(down)} MB are to be downloaded and ${inMB(up)} MB sent. Until then it takes ${inMB(whole)} MB in ${folder}.`,
  );

  const got = progress("Downloaded", down, piece, say);
  for (const one of files)
    await download(`${source}/blobs/${one.digest}`, one, fileOf(one.digest), got);
  const manifest = { mediaType, digest: from.digest, size: Buffer.byteLength(text) };
  await writeWhole(
    join(folder, "index.json"),
    JSON.stringify({ schemaVersion: 2, manifests: [manifest] }),
  );
  await writeWhole(join(folder, "oci-layout"), JSON.stringify({ imageLayoutVersion: "1.0.0" }));

  const { username: user, password: pass } = await login();
  await inTemporary(async (temporary) => {
    const tls = isHere(to.registry) ? "disabled" : "enabled";
    const settings = {
      hosts: { [to.registry]: { tls, user, pass, blobChunk: piece, blobMax: piece } },
      incDockerCred: false,
      incDockerCert: false,
    };
    const file = join(temporary, "config.json");
    await writeWhole(file, JSON.stringify(settings));
    const names = [`ocidir://${folder}@${from.digest}`, `${to.registry}/${to.name}:${to.tag}`];
    const copying = spawn(program, ["--verbosity", "debug", "image", "copy", ...names], {
      // Over HTTP/2 Cloudflare's registry ended a long copy with a PROTOCOL_ERROR.
      env: { REGCTL_CONFIG: file, HOME: temporary, GODEBUG: "http2client=0" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const sent = progress("Sent", up, piece, say);
    createInterface(copying.stderr).on("line", (line) => {
      if (line.includes('msg="Next chunk upload location received"')) sent(piece);
      else if (!/ level=(DEBUG|INFO) /.test(line)) say(line);
    });
    if ((await ended(copying)) !== 0)
      throw new SetupError("The image was not sent whole. It stays here for the next run.");
  });
  if (!(await hasImage(to, await login())))
    throw new SetupError(`${to.registry} has another image than the one that was copied.`);
  await rm(folder, { recursive: true });
}

const REGISTRY = "registry.cloudflare.com";
/** The name of the copies in the account. */
export const COPIES = "grovememory-groveindex";
/** A slow line can take hours to send the image, and the login must last as long. It is written down nowhere else. */
const [LOOKING, COPYING] = [5, 12 * 60];

/** The account's own copy of the published image. */
export async function accountImage({ cf, in: account }: Account) {
  const from = await publishedImage();
  const to = { ...from, registry: REGISTRY, name: `${account.account_id}/${COPIES}` };
  const login = (expiration_minutes: number, permissions: ("pull" | "push")[]) =>
    cf.containers.registries.credentials.generate(REGISTRY, {
      ...{ ...account, expiration_minutes, permissions },
    });
  return {
    /** As a Worker's settings name it. */
    reference: `${to.registry}/${to.name}@${to.digest}`,
    isThere: async () => hasImage(to, await login(LOOKING, ["pull"])),
    copy: async () => copyImage(from, to, () => login(COPYING, ["pull", "push"])),
  };
}
