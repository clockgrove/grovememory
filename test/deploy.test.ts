import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { checkServer } from "../scripts/check-server.ts";
import { openAccount, ROOT, type Wrangler } from "../scripts/cloudflare.ts";
import { publishedImage } from "../scripts/image.ts";
import { type Options, deployServer } from "../scripts/deploy.ts";
import { takeDown } from "../scripts/take-down.ts";
import { type Entry, entriesIn, entryOf } from "../src/keys.ts";
import { AUD, fakeCloudflare, INDEX_TOKEN, PERMISSIONS } from "./helpers/cloudflare.ts";

let cloud: Awaited<ReturnType<typeof fakeCloudflare>>;
let folder: string;
let said: string[];
beforeEach(async () => {
  cloud = await fakeCloudflare();
  folder = await mkdtemp(join(tmpdir(), "grovememory-test-"));
  await giveToken();
  said = [];
});
afterEach(async () => {
  cloud.stop();
  await rm(folder, { recursive: true });
});

const giveToken = () => writeFile(join(folder, "index-token"), INDEX_TOKEN, { mode: 0o600 });

const REFERENCE = `registry.cloudflare.com/0a/copy@sha256:${"c".repeat(64)}`;
/** The tags of the image's copies that the account has. */
let copies: string[];
beforeEach(() => {
  copies = [];
});
const image = {
  reference: REFERENCE,
  isThere: async () => copies.includes("1.1.0"),
  copy: async () => void copies.push("1.1.0"),
};

let code = "one";
/** Uploads what Wrangler would. `test/worker/deploy.test.ts` has the real one. */
const wrangler: Wrangler = async (args) => {
  const after = (flag: string) => args[args.indexOf(flag) + 1] ?? "";
  if (args.includes("--dry-run")) {
    await writeFile(join(after("--outdir"), "worker.js"), code);
    return "";
  }
  if (args.includes("list"))
    return JSON.stringify(copies.length ? [{ name: "grovememory-groveindex", tags: copies }] : []);
  if (args.includes("delete")) {
    copies = copies.filter((tag) => !args.includes(`grovememory-groveindex:${tag}`));
    return "";
  }
  const { containers } = JSON.parse(await readFile(after("--config"), "utf8"));
  assert.deepEqual(containers[0].images, { server: { image: REFERENCE } });
  assert.ok(await image.isThere());
  const file = after("--secrets-file");
  assert.equal((await stat(file)).mode & 0o077, 0);
  const secrets = Object.entries(JSON.parse(await readFile(file, "utf8")));
  const [name = "", index] = after("--var").split(/:(.*)/);
  const bindings = [
    ...secrets.map(([name, text]) => ({ type: "secret_text", name, text })),
    { type: "plain_text", name, text: index },
  ];
  const metadata = { bindings, annotations: { "workers/tag": after("--tag") } };
  const body = `name="metadata"\r\n\r\n${JSON.stringify(metadata)}\r\n`;
  const { cf, in: account } = await openAccount(cloud.env);
  const to = `/accounts/${account.account_id}/workers/scripts/grovememory`;
  await cf.put(to, { body: Buffer.from(body), maxRetries: 0 });
  cloud.has.container = true;
  await cf.put(`${to}/schedules`, { body: [{ cron: "* * * * *" }], maxRetries: 0 });
  return "";
};
const run = async (more: Partial<Options> = {}) =>
  deployServer({
    ...{ account: await openAccount(cloud.env), wrangler, folder, owner: "owner@example.com" },
    ...{ subdomain: "example", say: (line: string) => said.push(line), check: async () => [] },
    image,
    ...more,
  });
const keyIn = async (file: string) => (await readFile(join(folder, file), "utf8")).trim();
const entries = () => entriesIn(cloud.has.worker?.secrets.GROVEMEMORY_KEYS ?? "");
const scopeOf = async (file: string): Promise<Entry["scope"] | undefined> =>
  entryOf(`Bearer ${await keyIn(file)}`, entries())?.scope;

test("the stored headers helper reads the setup folder without shell settings", async () => {
  await run();
  const line = said.find((line) => line.includes("claude mcp add-json"));
  assert.ok(line);
  const shell = (command: string) =>
    execFileSync("sh", ["-c", command], {
      encoding: "utf8",
      env: { HOME: folder, PATH: process.env.PATH },
    });
  const { headersHelper } = JSON.parse(
    shell("printf %s " + line.split("--scope user grovememory ")[1]),
  );
  assert.deepEqual(JSON.parse(shell(headersHelper)), {
    Authorization: "Bearer " + (await keyIn("session-key")),
  });
});

test("it makes all that is missing, and a second run changes nothing", async () => {
  // The page opens for nobody at any step: the Worker comes up with keys and no whole sign-in.
  const atFirst: string[][] = [];
  cloud.on.change = () => {
    if (cloud.has.worker) atFirst.push(Object.keys(cloud.has.worker.secrets));
  };
  await run();
  const secrets = cloud.has.worker?.secrets ?? {};
  assert.ok(atFirst[0]?.includes("GROVEMEMORY_KEYS"));
  assert.ok(!atFirst[0]?.includes("GROVEMEMORY_ACCESS_TEAM"));
  assert.equal(secrets.GROVEMEMORY_OWNER_EMAIL, "owner@example.com");
  assert.equal(secrets.GROVEMEMORY_ACCESS_TEAM, "frosty-moon-7a3b");
  assert.equal(secrets.GROVEMEMORY_ACCESS_AUD, AUD);

  const [app, ...others] = cloud.has.apps;
  assert.deepEqual(others, []);
  assert.deepEqual(app?.allowed_idps, ["pin-1"]);
  assert.deepEqual(
    app?.destinations.map(({ uri }) => uri),
    ["grovememory.example.workers.dev"],
  );
  assert.deepEqual(
    app?.destinations[0]?.overrides?.map(({ path_pattern }) => path_pattern),
    ["/mcp", "/v1/*", "/healthz"],
  );
  assert.deepEqual(
    app?.policies.map(({ decision, include }) => [decision, include]),
    [["allow", [{ email: { email: "owner@example.com" } }]]],
  );

  for (const [file, scope] of [
    ["server-key", "write"],
    ["session-key", "read"],
  ] as const) {
    assert.equal(await scopeOf(file), scope);
    assert.equal((await stat(join(folder, file))).mode & 0o777, 0o600);
    assert.ok(!said.join("\n").includes(await keyIn(file)));
  }
  assert.equal(
    await readFile(join(folder, "server"), "utf8"),
    "https://grovememory.example.workers.dev\n",
  );
  assert.equal(entries().size, 2);
  assert.ok(!said.join("\n").includes(cloud.env.CLOUDFLARE_API_TOKEN));

  cloud.changes.length = 0;
  await run();
  assert.deepEqual(cloud.changes, []);
});

test("after a stop at any step, the next run goes on to the same end", async () => {
  await run();
  const steps = cloud.changes.length;
  assert.equal(steps, 10);
  const { worker: _, ...whole } = structuredClone(cloud.has);
  for (let step = 1; step <= steps; step++) {
    cloud.stop();
    cloud = await fakeCloudflare();
    await rm(folder, { recursive: true });
    await mkdir(folder);
    await giveToken();
    let left = step;
    cloud.on.change = () => {
      if (--left === 0) throw Object.assign(new Error("stopped"), { status: 400 });
    };
    await assert.rejects(run(), /stopped/);
    cloud.on.change = () => {};
    await run();
    const { worker, ...now } = cloud.has;
    assert.deepEqual(now, whole, `step ${step}`);
    assert.equal(worker?.secrets.GROVEMEMORY_ACCESS_AUD, AUD);
    assert.equal(await scopeOf("server-key"), "write");
  }
});

test("a dry run says what is missing and what it costs, and makes nothing", async () => {
  await run({ dryRun: true });
  assert.deepEqual(cloud.changes, []);
  await assert.rejects(stat(join(folder, "server-key")));
  await assert.rejects(stat(join(folder, "server")));
  assert.equal(said.filter((line) => line.startsWith("make")).length, 10);
  assert.deepEqual(said.join().match(/\$[\d.]+/g), ["$0.0185", "$56", "$0.144", "$105", "$5"]);

  await run();
  said = [];
  await run({ dryRun: true });
  assert.deepEqual(
    said.filter((line) => /^(make|change)/.test(line)),
    [],
  );
});

test("what is wrong is put right, and nothing else is touched", async () => {
  await run();
  const app = cloud.has.apps[0];
  const page = app?.destinations[0];
  assert.ok(app && page);
  const good = structuredClone(app);
  const other = { type: "public", uri: "other.example.com" } as const;
  const wrong: Record<string, () => unknown> = {
    "the page is public": () => page.overrides?.push({ path_pattern: "/*", behavior: "public" }),
    "someone else may": () =>
      app.policies[0]?.include.push({ email: { email: "other@example.com" } }),
    "everyone may": () => {
      app.policies[0] = { ...(app.policies[0] as (typeof app.policies)[0]), decision: "bypass" };
    },
    "another way to sign in": () => app.allowed_idps.push("other"),
    "its cookie goes to every site": () => delete app.same_site_cookie_attribute,
  };
  for (const [name, spoil] of Object.entries(wrong)) {
    Object.assign(app, structuredClone(good));
    app.destinations = [page, other];
    page.overrides = structuredClone(good.destinations[0]?.overrides);
    cloud.has.apps = [app];
    spoil();
    cloud.changes.length = 0;
    await run();
    assert.deepEqual(cloud.changes, ["PUT access/apps/app-1"], name);
    const now = cloud.has.apps[0];
    assert.deepEqual(now?.policies, good.policies, name);
    assert.deepEqual(now?.allowed_idps, good.allowed_idps, name);
    assert.equal(now?.same_site_cookie_attribute, "lax", name);
    assert.deepEqual(now?.destinations, [good.destinations[0], other], name);
  }

  cloud.changes.length = 0;
  code = "two";
  await run();
  const script = "PUT workers/scripts/grovememory";
  assert.deepEqual(cloud.changes, [script, `${script}/schedules`]);

  // A stop between the two steps of Wrangler leaves nothing to look after the index's server.
  cloud.has.schedules = [];
  await run();
  assert.equal(cloud.has.schedules.length, 1);
});

test("it names what the token lacks, before it changes anything", async () => {
  cloud.has.permissions = PERMISSIONS.filter((name) => !/R2|Apps/.test(name));
  await assert.rejects(run(), {
    message: "The token lacks: Workers R2 Storage: Edit; Access: Apps and Policies: Edit.",
  });
  cloud.has.permissions = PERMISSIONS.filter((name) => !/Tokens/.test(name));
  await assert.rejects(run(), /API Tokens: Read/);
  assert.deepEqual(cloud.changes, []);
});

test("the index's server is asked for where its bucket is, beside the record's", async () => {
  cloud.has.buckets.grovememory = { location: "WEUR", names: [] };
  await run();
  assert.equal(cloud.has.buckets["grovememory-index"]?.location, "WEUR");
  const { index, secrets } = cloud.has.worker ?? {};
  assert.equal(index?.SERVER_LOCATION, "weur");
  assert.equal(index?.SERVER_SIZE, "standard-3");
  assert.match(String(index?.GROVEINDEX_COPY_ENDPOINT), /^https:.*r2\.cloudflarestorage\.com$/);
  // The Worker's own key opens the index's server, which has only its hash.
  const { keys } = JSON.parse(secrets?.GROVEINDEX_CONFIG_JSON ?? "");
  const key = secrets?.GROVEINDEX_API_KEY;
  const its = entriesIn(JSON.stringify(keys));
  assert.equal(entryOf(`Bearer ${key}`, its)?.scope, "write");
  assert.equal(entryOf(`Bearer ${key}`, entries()), undefined);

  cloud.has.buckets["grovememory-index"] = { location: "ENAM", names: [] };
  await assert.rejects(run(), /is in weur, and grovememory-index in enam/);
});

test("it takes only a token for the index's bucket, and asks for one", async () => {
  for (const bucket of ["grovememory", undefined]) {
    cloud.has.indexToken.bucket = bucket;
    await assert.rejects(run(), /not one for that bucket alone/);
  }
  await rm(join(folder, "index-token"));
  await assert.rejects(run(), /create an Account API token/);
  assert.equal(cloud.has.worker, undefined);
});

test("the image is copied once, and nothing is deployed without it", async () => {
  await run({ dryRun: true });
  assert.deepEqual(copies, []);
  assert.match(said.join("\n"), /^make .*copy of the index's image/m);
  const copy = () => Promise.reject(new Error("The line broke."));
  await assert.rejects(run({ image: { ...image, copy } }), /The line broke/);
  assert.equal(cloud.has.worker, undefined);
  await run();
  await run();
  assert.deepEqual(copies, ["1.1.0"]);
});

test("a computer without the keys does not shut out the one that has them", async () => {
  await run();
  const before = await keyIn("session-key");
  await rm(join(folder, "session-key"));
  cloud.changes.length = 0;
  await assert.rejects(run(), /session-key/);
  assert.deepEqual(cloud.changes, []);
  await run({ newKeys: true });
  assert.equal(entryOf(`Bearer ${before}`, entries()), undefined);
  assert.equal(await scopeOf("session-key"), "read");
});

test("taking it down leaves the bucket unless its name is typed", async () => {
  await run();
  const { grovememory: record, "grovememory-index": index } = cloud.has.buckets;
  assert.ok(record && index);
  record.names = Array.from({ length: 1500 }, (_, n) => `record/items/${n}.md`);
  index.names = ["index/current"];
  const down = async (answer: string) =>
    takeDown({
      ...{ account: await openAccount(cloud.env), wrangler, folder, say: () => {} },
      ask: async () => answer,
    });
  copies.push("0.9.0");
  await down("yes");
  assert.deepEqual(copies, []);
  const { worker, apps, container, buckets } = cloud.has;
  assert.deepEqual([worker, apps, container], [undefined, [], false]);
  assert.deepEqual(Object.keys(buckets), ["grovememory"]);
  assert.equal(record.names.length, 1500);
  for (const file of ["server-key", "session-key", "index-key", "index-token", "server"])
    await assert.rejects(stat(join(folder, file)));
  await down("grovememory");
  assert.deepEqual(cloud.has.buckets, {});
});

test("the look from outside names what is open that should not be, and the reverse", async () => {
  const say = (line: string) => said.push(line);
  const server = { url: "https://memory.example", team: "a", key: "k", feeder: "f", tag: "t", say };
  const look = (answer: () => Response) =>
    checkServer(server, { fetch: async () => answer(), forMs: 0, startMs: 0 });
  const deploy = { id: "1", tag: "t", isServing: true };
  const inAnother = { server: { region: "enam", wantedRegion: "wnam" }, deploy };
  const wrong = await look(() => Response.json(inAnother));
  assert.equal(wrong.length, 5);
  assert.match(said.join(), /enam.*wnam/);
  const elsewhere = () =>
    new Response(null, { status: 302, headers: { Location: "https://b.cloudflareaccess.com/" } });
  assert.equal((await look(elsewhere)).length, 7);
});

test("it waits for the deployed version of the index's server, and tries one that was given up again", async () => {
  const old = { deploy: { id: "1", tag: "old", isServing: true } };
  const starting = { deploy: { id: "2", tag: "new", isServing: false } };
  const right = { deploy: { ...starting.deploy, isServing: true } };
  const givenUp = { at: "2030-01-31T08:10:00.000Z", reason: "timeout" };
  const failed = { deploy: { ...starting.deploy, failed: givenUp } };
  const later = (one: typeof failed) => ({ ...one, deploy: { ...one.deploy, id: "3" } });
  const look = async (states: object[], again?: () => Promise<unknown>) => {
    said = [];
    const left = [...states];
    const answer = async (input: URL | RequestInfo) =>
      String(input).endsWith("/v1/search") ? Response.json(left.shift()) : new Response();
    const wrong = await checkServer(
      {
        ...{ url: "https://memory.example", team: "a", key: "k", feeder: "f", tag: "new" },
        ...{ again, say: (line) => said.push(line) },
      },
      { fetch: answer, forMs: 0, startMs: 1000, pauseMs: 1 },
    );
    assert.deepEqual(left, []);
    return wrong.filter((line) => /index|version/.test(line));
  };
  assert.deepEqual(await look([old, old, starting, starting, right]), []);
  assert.equal(said.length, 2);
  assert.match((await look([old, starting, failed])).join(), /given up at 2030-01-31/);

  // What the deploy before says is not taken for the new one's.
  let times = 0;
  const again = async () => times++;
  const tried = { deploy: { ...right.deploy, id: "3" } };
  assert.deepEqual(await look([failed, failed, tried], again), []);
  assert.match((await look([failed, later(failed)], again)).join(), /given up/);
  assert.equal(times, 2);
});

test("it says the reason that GroveIndex gives for an update that was given up", async () => {
  const says = async (why: object) => {
    const failed = { at: "2030-01-31T08:10:00.000Z", ...why };
    const deploy = { id: "2", tag: "new", isServing: false, failed };
    const wrong = await checkServer(
      {
        ...{ url: "https://memory.example", team: "a", key: "k", feeder: "f", tag: "new" },
        say: () => {},
      },
      { fetch: async () => Response.json({ deploy }), forMs: 0, startMs: 0 },
    );
    return /as the new one ([^.]+)\./.exec(wrong.at(-1) ?? "")?.[1];
  };
  assert.equal(await says({ reason: "stopped", exitCode: 0 }), "stopped with exit code 0");
  assert.equal(await says({ reason: "stopped" }), "stopped");
  assert.equal(await says({ reason: "running" }), "was running, but not ready in time");
  assert.equal(await says({ reason: "unreachable" }), "could not be reached");
  assert.equal(await says({ reason: "version-mismatch" }), "was not the deployed version");
  assert.equal(await says({ reason: "timeout" }), "was not ready in time");
});

test("it says why an earlier update was given up before it deploys it again", async () => {
  const said: string[] = [];
  let isTried = false;
  const failed = { at: "2030-01-31T08:10:00.000Z", reason: "stopped", exitCode: 3 };
  const answer = async () =>
    Response.json({
      deploy: isTried
        ? { id: "3", tag: "new", isServing: true }
        : { id: "2", tag: "new", isServing: false, failed },
    });
  const again = async () => {
    assert.match(said.join(), /given up at 2030-01-31.*as the new one stopped with exit code 3\./);
    isTried = true;
  };
  const wrong = await checkServer(
    {
      ...{ url: "https://memory.example", team: "a", key: "k", feeder: "f", tag: "new" },
      ...{ again, say: (line) => said.push(line) },
    },
    { fetch: answer, forMs: 0, startMs: 0 },
  );
  assert.ok(isTried);
  assert.doesNotMatch(wrong.join(), /given up/);
});

test("the image of GroveIndex is the one for text, of the package's release", async () => {
  const { devDependencies } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
  assert.equal((await publishedImage()).tag, `${devDependencies["@clockgrove/groveindex"]}-text`);
});

test("what was deployed in this run is not deployed again", async () => {
  const again: boolean[] = [];
  const check: Options["check"] = async (server) => {
    again.push(server.again !== undefined);
    assert.equal(server.tag, cloud.has.worker?.tag);
    return [];
  };
  await run({ check });
  await run({ check });
  assert.deepEqual(again, [false, true]);
});

test("a command that is interrupted leaves no file and no command of its own behind", async () => {
  const module = join(import.meta.dirname, "../scripts/cloudflare.ts");
  const code = `
    import { spawn } from "node:child_process";
    import { ended, inTemporary } from ${JSON.stringify(module)};
    await inTemporary(async (folder) => {
      const child = spawn("sleep", ["1000"], { stdio: ["ignore", "inherit", "inherit"] });
      console.log(folder);
      await ended(child);
    });`;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const command = spawn("node", ["--input-type=module-typescript", "-e", code]);
    const [line] = await once(command.stdout, "data");
    const temporary = String(line).trim();
    assert.ok(await stat(temporary));
    command.kill(signal);
    // Its output closes once the command that it had started is gone too.
    assert.deepEqual(await once(command, "close"), [null, signal]);
    await assert.rejects(stat(temporary), { code: "ENOENT" });
  }
});

test("a verified deployment lets setup use a server again", async () => {
  const local = join(folder, "local-only");
  await writeFile(local, "");
  await run();
  await assert.rejects(stat(local), { code: "ENOENT" });
});
