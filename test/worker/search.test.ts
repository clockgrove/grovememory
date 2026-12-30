/** Search over `/mcp`, with a GroveIndex server on this machine beside the Worker. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import {
  createKey,
  type LocalIndex,
  openIndex,
  type RunningServer,
  ScriptedEmbedder,
  startServer,
} from "@clockgrove/groveindex";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createTestHarness } from "wrangler";
import { checkServer } from "../../scripts/check-server.ts";
import { FIELDS } from "../../src/hits.ts";
import { type Item, toMarkdown } from "../../src/items.ts";
import { createServer } from "../../src/mcp.ts";
import { projectNames } from "../../src/redact.ts";
import { TEST_KEY } from "../helpers/redactor.ts";
import { openSearch } from "../../src/search.ts";
import type { Deploy } from "../../src/server-search.ts";
import { openServer } from "../../src/sync.ts";
import { Event } from "../../src/usage.ts";
import type { Env } from "../../src/worker.ts";
import { checkCrowded, crowded } from "../helpers/crowded.ts";
import { does, late, retract, said } from "../helpers/items.ts";
import { entry, keyOf, secrets } from "../helpers/keys.ts";
import { recordOf } from "../helpers/record.ts";
import { workerWith } from "../helpers/worker.ts";

const embedder = new ScriptedEmbedder(64, { inputs: ["text"] });
const key = createKey({ scope: "write", label: "" });
const FEEDER = { Authorization: `Bearer ${keyOf("feeder")}` };

/**
 * The most bytes that the index's server takes at once, so that it refuses a long text. Miniflare fails
 * now and then when a request of several pieces is refused before its end, so it is small.
 */
const LIMIT = 3000;

/** The index's server, in a folder of its own. */
let index: LocalIndex;
let running: RunningServer;
let port = 0;
let folder = "";
const start = async (bodyLimit?: number) => {
  index = await openIndex({ backend: "local", dir: folder, fields: FIELDS, embedder });
  const served = { keys: [key.entry], indexes: [index], port, bodyLimit };
  running = await startServer({ ...served, log: () => {} });
  port = Number(new URL(running.url).port);
};
const stop = async () => {
  await running.close();
  await index.close();
};
const empty = async () => {
  await rm(folder, { recursive: true, force: true });
  folder = await mkdtemp(join(tmpdir(), "index-"));
};

/** What the Worker would run as the index's server. */
const ONE = { version: "one", readiness: true as true | object, aheadMs: 0 };
let deployed = ONE;
const says = createHttpServer((_, answer) => answer.end(JSON.stringify(deployed)));

let server: ReturnType<typeof createTestHarness>;
before(async () => {
  await empty();
  await start(LIMIT);
  await new Promise<void>((resolve) => says.listen(0, "127.0.0.1", resolve));
  server = createTestHarness({
    workers: [
      workerWith(
        {
          ...secrets(entry("feeder", "write"), entry("session", "read")),
          GROVEINDEX_CONFIG_JSON: JSON.stringify({ keys: [key.entry] }),
          GROVEINDEX_API_KEY: key.secret,
          INDEX_HERE: running.url,
          DEPLOYED_HERE: `http://127.0.0.1:${(says.address() as AddressInfo).port}`,
        },
        "test/helpers/worker-with-index.ts",
      ),
    ],
  });
  await server.listen();
});
beforeEach(async () => {
  deployed = ONE;
  await stop();
  await empty();
  await start(LIMIT);
});
afterEach(() => server.reset());
after(async () => {
  await server.close();
  says.close();
  await stop();
  await rm(folder, { recursive: true });
});

const put = async (...items: Item[]) => {
  for (const item of items) {
    const init = { method: "PUT", body: toMarkdown(item), headers: FEEDER };
    assert.ok((await server.fetch(`/v1/items/${item.id}`, init)).ok);
  }
};
const until = async (isSo: () => Promise<boolean>) => {
  while (!(await isSo())) await wait(20);
};
/** What `GET /v1/search` says of the deploy. */
const deployOf = async () => {
  const answer = await server.fetch("/v1/search", { headers: FEEDER });
  return ((await answer.json()) as { deploy: Deploy }).deploy;
};
/** Waits until the index has all that it takes, and gives how many it refused. */
const filled = async () => {
  let refused = 0;
  await until(async () => {
    const answer = await server.fetch("/v1/search", { headers: FEEDER });
    if (!answer.ok) return false;
    const state = (await answer.json()) as { isBehind: boolean; refused: number };
    refused = state.refused;
    return !state.isBehind;
  });
  return refused;
};

async function ask(transport: Transport, name: string, args = {}) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  const { content, isError } = await client.callTool({ name, arguments: args });
  await client.close();
  return { text: (content as { text: string }[])[0]?.text ?? "", isError: isError ?? false };
}
const overHttp = async (name: string, args = {}) => {
  const { url } = await server.listen();
  const requestInit = { headers: FEEDER };
  return ask(new StreamableHTTPClientTransport(new URL("/mcp", url), { requestInit }), name, args);
};
const search = (query: string) => overHttp("search_memory", { query });

const items: Item[] = [
  ...said("green", 1, { text: "paint the shed door green" }),
  ...said("blue", 3, { text: "paint the shed door blue", ...does("replaces", "green", "yes") }),
  ...said("gate", 4, { text: "oil the hinges of the gate" }),
  { ...late, id: "n", kind: "note", session: "b", basis: "inferred", text: "the shed is dry" },
];

test("a scheduled event asks the index server before any search", async () => {
  const asked = () => {
    reached = true;
  };
  let reached = false;
  says.once("request", asked);
  try {
    const result = await server.getWorker().scheduled({ cron: "* * * * *" });
    assert.equal(result.outcome, "ok");
    assert.equal(reached, true);
  } finally {
    says.off("request", asked);
  }
});

async function connect(t: TestContext, id?: string) {
  const { url } = await server.listen();

  const feeder = openServer(folder, {
    GROVEMEMORY_SERVER: String(url),
    GROVEMEMORY_SERVER_KEY: keyOf("feeder"),
  });
  assert.ok(feeder);
  const socket = await feeder.open(id);
  t.after(() => socket.close());
  const heard: string[] = [];
  socket.addEventListener("message", ({ data }) => heard.push(String(data)));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", reject);
  });
  return heard;
}

test("live search words are sent once across overlapping connections and never replayed", async (t) => {
  const owner = crypto.randomUUID();
  const response = await server.fetch("/v1/files/record-id", {
    method: "PUT",
    headers: FEEDER,
    body: owner,
  });
  assert.equal(await response.text(), owner);
  assert.equal((await search("away")).isError, false);
  const listeners = [await connect(t, owner), await connect(t, owner)];
  assert.equal((await search("present")).isError, false);
  listeners.push(await connect(t, owner));
  assert.equal((await search("later")).isError, false);
  await until(async () =>
    listeners.every(
      (heard, i) => heard.filter((line) => line === "changed").length >= (i === 2 ? 2 : 4),
    ),
  );
  const received = listeners
    .flat()
    .filter((line) => line !== "changed")
    .map((line) => JSON.parse(line).words);
  assert.deepEqual(received.sort(), ["later", "present"]);
});

test("search words stay out of the bucket, object storage, logs and errors", async (t) => {
  await put(...items);
  await filled();
  const owner = crypto.randomUUID();
  await server.fetch("/v1/files/record-id", { method: "PUT", headers: FEEDER, body: owner });
  const heard = await connect(t, owner);
  const marker = "orchidquartz";
  assert.equal((await search(marker)).isError, false);
  await until(async () => heard.some((line) => line.includes(marker)));
  const failed = await search(marker.repeat(Math.ceil(LIMIT / marker.length)));
  assert.equal(failed.isError, true);
  assert.ok(!failed.text.includes(marker));
  const worker = server.getWorker<
    Omit<Env, "MEMORY"> & {
      MEMORY: DurableObjectNamespace<import("../helpers/worker-with-index.ts").Memory>;
    }
  >();
  const { BUCKET, MEMORY } = await worker.getEnv();
  const files = await BUCKET.list();
  assert.equal(files.truncated, false);
  assert.ok(files.objects.some(({ key }) => key.startsWith("events/")));
  for (const { key } of files.objects) {
    const body = await (await BUCKET.get(key))?.text();
    assert.ok(body !== undefined && !key.includes(marker) && !body.includes(marker));
  }
  const storage = await worker.getDurableObjectStorage("MEMORY", { name: "memory" });
  const rows = await storage.exec("SELECT * FROM copy");
  assert.ok(rows.length > 0);
  assert.ok(!JSON.stringify(rows).includes(marker));
  assert.ok(!JSON.stringify(await MEMORY.getByName("memory").storedEntries()).includes(marker));
  const logs = server.getLogs();
  assert.ok(logs.some(({ message }) => message.includes("index_call")));
  assert.ok(!JSON.stringify(logs).includes(marker));
});

test("only the subscribed feeder hears live words with the search event id", async (t) => {
  await put(...items);
  await filled();
  const owner = crypto.randomUUID();
  const response = await server.fetch("/v1/files/record-id", {
    method: "PUT",
    headers: FEEDER,
    body: owner,
  });
  assert.equal(await response.text(), owner);
  const denied = await server.fetch("/v1/changes", {
    headers: {
      Upgrade: "websocket",
      Authorization: `Bearer ${keyOf("session")}`,
      "GroveMemory-Searches": owner,
    },
  });
  assert.equal(denied.status, 401);
  const regular = await connect(t);
  const other = await connect(t, crypto.randomUUID());
  const subscribed = await connect(t, owner);
  assert.equal((await search("hinges")).isError, false);
  await until(async () =>
    [regular, other, subscribed].every((heard) => heard.filter((s) => s === "changed").length >= 2),
  );
  for (const heard of [regular, other]) assert.deepEqual(heard, ["changed", "changed"]);
  const frames = subscribed.filter((s) => s !== "changed");
  assert.equal(frames.length, 1);
  const frame = JSON.parse(frames[0] ?? "");
  assert.equal(frame.words, "hinges");
  const { BUCKET } = await server.getWorker<Env>().getEnv();
  const expected = await index.find({ words: "hinges", limit: 20 });
  const events = [];
  for (const { key } of (await BUCKET.list({ prefix: "events/" })).objects) {
    const body = await (await BUCKET.get(key))?.text();
    assert.ok(body);
    assert.doesNotMatch(body, /hinges/);
    for (const line of body.trim().split("\n")) {
      const e = Event.parse(JSON.parse(line));
      if (e.kind === "searched") events.push(e);
    }
  }
  assert.equal(events.length, 1);
  assert.equal(events[0]?.search, frame.search);
  assert.equal(events[0]?.at, frame.at);
  assert.deepEqual(
    events[0]?.hits,
    expected.hits.map((h) => h.id),
  );
  assert.deepEqual(
    events[0]?.scores,
    expected.hits.map((h) => h.signals.find((s) => s.signal === "words-text")?.score),
  );
});

test("Worker records only valid session headers on searched and served", async () => {
  await put(...items);
  await filled();
  const { url } = await server.listen();
  const { BUCKET } = await server.getWorker<Env>().getEnv();
  const status = await server.fetch("/v1/search", { headers: FEEDER });
  const { deploy } = (await status.json()) as { deploy: { id: string } };
  for (const session of ["gate-1", undefined, "bad name"]) {
    const headers = { ...FEEDER, ...(session && { "GroveMemory-Session": session }) };
    const transport = new StreamableHTTPClientTransport(new URL("/mcp", url), {
      requestInit: { headers },
    });
    const answer = await ask(transport, "search_memory", { query: "hinges" });
    assert.equal(answer.isError, false);
    assert.match(answer.text, /hinges/);
  }
  const sessions = { served: [] as (string | undefined)[], searched: [] as (string | undefined)[] };
  for (const { key } of (await BUCKET.list({ prefix: "events/" })).objects) {
    const file = await BUCKET.get(key);
    assert.ok(file);
    for (const line of (await file.text()).trim().split("\n")) {
      const event = Event.parse(JSON.parse(line));
      if (event.kind === "served" || event.kind === "searched") {
        assert.equal(event.program, deploy.id);
        sessions[event.kind].push(event.session);
        assert.ok(!("draws" in event));
      }
    }
  }
  for (const seen of Object.values(sessions))
    assert.deepEqual(seen.sort(), ["gate-1", undefined, undefined]);
});

test("it finds what the local index finds, and says the same of it", async (t) => {
  await put(...items);
  await filled();
  const dir = await mkdtemp(join(tmpdir(), "search-"));
  const local = await openSearch({ GROVEMEMORY_INDEX_DIR: dir }, { embedder });
  t.after(async () => {
    await local.close();
    await rm(dir, { recursive: true });
  });
  const record = await recordOf(...items);
  for (const query of ["shed door", "hinges", "nothing of the kind"]) {
    const [theirs, ours] = InMemoryTransport.createLinkedPair();
    await createServer({ record, search: local }).connect(ours);
    assert.deepEqual(await search(query), await ask(theirs, "search_memory", { query }));
  }
});

test("crowded search stops at 20 ordinary places on the server", async () => {
  // Let the server read whole batches. An early 413 can cancel Miniflare's upload mid-stream.
  await stop();
  await start();
  const { query, orders, notes } = crowded();
  // 80 orders leave exactly 20 notes in the first 100, with five more on the next page.
  await put(...orders.slice(0, 80).flat(), ...notes);
  assert.equal(await filled(), 0);
  const finds = () =>
    server
      .getLogs()
      .filter(
        ({ message }) => message.includes("index_call") && JSON.parse(message).operation === "find",
      ).length;
  const before = finds();
  assert.equal((await overHttp("search_memory", { query, once: true })).isError, false);
  assert.equal(finds() - before, 1);
  const enough = await search(query);
  assert.equal(enough.isError, false, enough.text);
  checkCrowded(enough.text, 79);
  assert.equal(finds() - before, 2);

  await put(...orders.slice(80).flat());
  assert.equal(await filled(), 0);
  const remote = await search(query);
  assert.equal(finds() - before, 4);
  assert.equal(remote.isError, false, remote.text);
  checkCrowded(remote.text, 89);
});

test("a text that is replaced or taken back is removed from the index", async () => {
  await put(...items);
  await filled();
  const [message] = items as [Item & { text: string }];
  const from = new Date().toISOString();
  await put({ ...message, text: "paint the shed door [name:3fa9c1d2e0]" }, retract("n"));
  await filled();
  const { documents, removal } = await index.status();
  assert.equal(documents, items.length - 1);
  // It waits for the files to be written again without what was removed.
  assert.ok(removal?.complete === false && (removal.since ?? "") >= from);
  const { hits } = await index.find({ words: "3fa9c1d2e0", mode: "keyword" });
  assert.deepEqual(
    hits.map(({ id }) => id),
    [message.id],
  );
});

test("an index that is lost is made again from the record", async () => {
  await put(...items);
  await filled();
  const found = await search("shed door");
  await stop();
  await empty();
  await start(LIMIT);
  assert.match((await search("shed door")).text, /does not have the whole record/);
  await filled();
  assert.deepEqual(await search("shed door"), found);
});

test("a text that the index refuses holds up no other, and is tried again once it or the index changes", async () => {
  const [message, ...rest] = items as [Item & { text: string }, ...Item[]];
  const long = { ...message, text: "shed ".repeat(LIMIT / 5) };
  await put(long, ...rest);
  assert.equal(await filled(), 1);
  const calls = server.getLogs().filter(({ message }) => message.includes("index_call"));
  assert.ok(!calls.some(({ message }) => /shed|hinges/.test(message)));
  const refused = calls.map(({ message }) => JSON.parse(message)).filter(({ code }) => code);
  assert.ok(refused.length > 0);
  for (const { code, status, operation, ms, timing, requestId } of refused) {
    assert.deepEqual([code, status, operation], ["payload_too_large", 413, "put"]);
    assert.ok(ms >= 0 && /total;dur=/.test(timing) && requestId);
  }
  assert.equal((await index.status()).documents, items.length - 1);
  // It is not taken for one that the index lacks.
  assert.doesNotMatch((await search("hinges")).text, /does not have the whole record/);
  assert.equal(await filled(), 1);

  await put(message);
  assert.equal(await filled(), 0);
  assert.equal((await index.status()).documents, items.length);

  // A new index in place of one that was lost may take it.
  await put(long);
  assert.equal(await filled(), 1);
  await stop();
  await empty();
  await start(LIMIT * 10);
  await search("hinges");
  assert.equal(await filled(), 0);
  assert.equal((await index.status()).documents, items.length);
});

test("without its index the rest works, and it fills the index once that is back", async () => {
  await put(...items.slice(0, 2));
  await filled();
  await stop();
  await put(...items.slice(2));
  const { text, isError } = await search("shed");
  assert.ok(isError && !text.includes("\n"));
  assert.equal((await server.fetch("/v1/search", { headers: FEEDER })).status, 503);
  assert.match((await overHttp("what_holds")).text, /hinges/);
  await start(LIMIT);
  await filled();
  assert.match((await search("hinges")).text, /hinges/);
});

test("it says whether the index's server that answers is the deployed one", async () => {
  const isServing = async () => (await deployOf()).isServing;
  assert.equal(await isServing(), true);
  deployed = { ...ONE, version: "two", readiness: { reason: "running" } };
  assert.equal(await isServing(), false);
  deployed.readiness = true;
  assert.equal(await isServing(), true);
});

test("when an update was given up, it says why, and so does deployment", async () => {
  const { id, tag } = await deployOf();
  deployed = { ...ONE, version: "two", readiness: { reason: "stopped", exitCode: 3 } };
  assert.deepEqual(await deployOf(), { id, tag, isServing: false });
  deployed.aheadMs = 11 * 60_000;
  const { failed, ...rest } = await deployOf();
  assert.deepEqual(rest, { id, tag, isServing: false });
  assert.deepEqual(failed, { at: failed?.at, reason: "stopped", exitCode: 3 });
  assert.ok(Date.parse(failed.at) > 0);

  const at = { url: "https://memory.example", team: "a", key: "k", feeder: keyOf("feeder"), tag };
  const fetch = (async (input: URL, init?: RequestInit) =>
    server.fetch(new URL(input).pathname, init as object)) as unknown as typeof globalThis.fetch;
  const wrong = await checkServer({ ...at, say: () => {} }, { fetch, forMs: 0, startMs: 0 });
  assert.match(
    wrong.at(-1) ?? "",
    new RegExp(`given up at ${failed.at}, as the new one stopped with exit code 3\\.`),
  );
});

test("the index can't be reached from outside, with any key", async () => {
  await put(...items);
  await filled();
  for (const Authorization of [FEEDER.Authorization, `Bearer ${key.secret}`])
    for (const path of ["/v1/collections/default/find", "/v1/find", "/v1/collections", "/readyz"]) {
      const init = { method: "POST", body: '{"words":"shed"}', headers: { Authorization } };
      assert.equal((await server.fetch(path, init)).status, 401, path);
    }
});

test("connected tools read, save and search through the Worker", async (t) => {
  await put(...items);
  const home = await mkdtemp(join(tmpdir(), "connected-"));
  const settings = join(home, "moved settings");
  await mkdir(settings, { recursive: true });
  t.after(() => rm(home, { recursive: true }));
  const env = {
    ...process.env,
    HOME: home,
    GROVEMEMORY_CONFIG_DIR: settings,
    CLAUDE_CODE_SESSION_ID: "shed",
    GROVEMEMORY_SERVER: String((await server.listen()).url),
  };
  const file = join(settings, "session-key");
  const key = keyOf("session");
  await writeFile(file, key + "\n", { mode: 0o600 });
  const run = async (...args: string[]) => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { env });
    assert.ok(!(stdout + stderr).includes(key));
    return stdout.trim();
  };
  const help = await run("src/grovememory.ts", "connect", "on");
  const command = /^GROVEMEMORY_CONFIG_DIR=.* grovememory session what_holds$/m.exec(help)?.[0];
  assert.ok(command);
  await writeFile(join(settings, "server"), env.GROVEMEMORY_SERVER);
  await symlink(
    join(import.meta.dirname, "../../src/grovememory.ts"),
    join(settings, "grovememory"),
  );
  const printed = (id: string) =>
    promisify(execFile)("sh", ["-c", command], {
      cwd: settings,
      env: { HOME: home, PATH: settings + ":" + process.env.PATH, CLAUDE_CODE_SESSION_ID: id },
    });
  assert.match((await printed("shed")).stdout, /\[blue\]/);
  await assert.rejects(printed("other"), {
    code: 1,
    stdout: "",
    stderr:
      /not connected to GroveMemory\. Run GROVEMEMORY_CONFIG_DIR=.+ grovememory connect on in Claude Code\./,
  });
  const call = (name: string, args = {}) => run("src/session.ts", name, JSON.stringify(args));
  assert.match(await call("what_holds"), /\[blue\]/);
  await writeFile(join(settings, "key"), TEST_KEY.toString("hex"), { mode: 0o600 });
  await writeFile(join(settings, "remove.txt"), "Quarry");
  const saved = projectNames(TEST_KEY, ["Quarry"])("east-quarry");
  await put(...said("path", 5, { applies: [saved] }));
  assert.match(await call("what_holds", { project: "East-Quarry" }), /\[path\]/);
  assert.doesNotMatch(await call("what_holds", { project: "other" }), /\[path\]/);
  assert.match(await call("what_holds", { project: "*" }), /\[path\]/);
  assert.equal(
    await call("add_note", { text: "The latch sticks.", basis: "inferred", session: "other" }),
    "Saved as your session's inferred note, not as the person's words. It changes nothing that holds.",
  );
  await filled();
  assert.match(await call("search_memory", { query: "latch" }), /The latch sticks\..*> shed/s);
  const codex = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["src/grovememory.ts", ...args],
      {
        env: { ...env, CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: "orchard" },
      },
    );
    return stdout;
  };
  await codex("connect", "on");
  assert.match(await codex("session", "what_holds"), /\[blue\]/);
  assert.match(
    await codex(
      "session",
      "add_note",
      JSON.stringify({ text: "Replace the latch.", basis: "inferred", session: "other" }),
    ),
    /Saved as your session's inferred note/,
  );
  await filled();
  assert.match(
    await codex("session", "search_memory", '{"query":"latch"}'),
    /Replace the latch\..*> orchard/s,
  );
  await writeFile(file, keyOf("unknown"));
  await assert.rejects(call("what_holds"), {
    code: 1,
    stdout: "",
    stderr: "Could not call GroveMemory. Check the arguments, settings and key permissions.\n",
  });
  await writeFile(file, key);
  await run("src/connect.ts", "off");
  await assert.rejects(call("what_holds"), { code: 1, stdout: "", stderr: /not connected/ });
});
