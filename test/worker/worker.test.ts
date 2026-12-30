/** Runs the Worker itself, as Wrangler builds it, with a bucket on this machine. */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as link } from "../../src/connect.ts";
import { openRecord } from "../../src/open.ts";
import { openServer, Sync } from "../../src/sync.ts";
import { testRedactor } from "../helpers/redactor.ts";
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { createTestHarness } from "wrangler";
import type { ItemSummary } from "../../src/item-summary.ts";
import { fromMarkdown, type Item, toMarkdown } from "../../src/items.ts";
import { createServer } from "../../src/mcp.ts";
import type { Decisions, Overview, Settings } from "../../src/page-data.ts";
import { readPageFiles } from "../../src/page-files.ts";
import { madeUp } from "../../src/page-made-up.ts";
import type { Storage } from "../../src/storage.ts";
import { Usage } from "../../src/usage.ts";
import type { Env } from "../../src/worker.ts";
import { makeKey, SETTINGS, serveKeys, withToken } from "../helpers/access.ts";
import { does, said } from "../helpers/items.ts";
import { entry, keyOf, secrets } from "../helpers/keys.ts";
import { recordOf } from "../helpers/record.ts";
import { workerWith } from "../helpers/worker.ts";

const bearer = (keyId: string, secret?: string) => ({
  Authorization: `Bearer ${keyOf(keyId, secret)}`,
});
const [FEEDER, SESSION] = [bearer("feeder"), bearer("session")];

const both = {
  ...secrets(entry("feeder", "write"), entry("session", "read")),
  ...SETTINGS,
};
/** What the Worker asks of the team's address is answered here. */
const access = await makeKey("one");
after(serveKeys(() => [access]));
const options = { workers: [workerWith(both)] };
const server = createTestHarness(options);
before(async () => void (await server.listen()));
afterEach(() => server.reset());
after(() => server.close());

const bucket = async () => (await server.getWorker<Env>().getEnv()).BUCKET;
const pathsIn = async (prefix: string) =>
  (await (await bucket()).list({ prefix })).objects.map(({ key }) => key);

/** The events, read as every other source's are. */
const eventsIn = async () => {
  const files = await bucket();
  const storage: Pick<Storage, "list" | "read"> = {
    list: pathsIn,
    read: async (path) => (await files.get(path))?.text(),
  };
  return new Usage(storage as Storage, "server").events();
};

const put = async (item: Item, headers = FEEDER) =>
  (await server.fetch(`/v1/items/${item.id}`, { method: "PUT", body: toMarkdown(item), headers }))
    .status;
const since = async (time?: string) => {
  const query = time === undefined ? "" : `?since=${time}`;
  const answer = await server.fetch(`/v1/items${query}`, { headers: FEEDER });
  const items: Item[] = [];
  for (const { id } of (await answer.json()) as ItemSummary[])
    items.push(
      fromMarkdown(await (await server.fetch(`/v1/items/${id}`, { headers: FEEDER })).text()),
    );
  return items;
};
const untimed = (items: Item[]) => items.map(({ receivedAt: _, ...item }) => item);

async function connect(transport: Transport) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  return client;
}
const overHttp = async (headers = SESSION) => {
  const { url } = await server.listen();
  return connect(
    new StreamableHTTPClientTransport(new URL("/mcp", url), { requestInit: { headers } }),
  );
};
const ask = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const { content, isError } = await client.callTool({ name, arguments: args });
  return { text: (content as { text: string }[])[0]?.text ?? "", failed: isError === true };
};
const cursorIn = ({ text }: { text: string }) => /^Cursor: (.*)$/m.exec(text)?.[1];
/** What an answer says beside when it was asked for. */
const entriesOf = ({ text }: { text: string }) => text.split("\n\n").slice(1);

const SHED = [
  ...said("green", 1, { text: "The shed door is green." }),
  ...said("blue", 2, { text: "The shed door is blue.", ...does("replaces", "green", "yes") }),
];
const NOTE = { text: "The hinge sticks.", basis: "inferred", session: "b" };

test("the tools are those of the local server and answer the same from one record", async () => {
  for (const item of SHED) assert.equal(await put(item), 201);
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createServer({ record: await recordOf(...SHED) }).connect(far);
  const [local, http] = [await connect(near), await overHttp()];
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(await http.listTools(), plain(await local.listTools()));
  for (const [name, args] of [
    ["what_holds", {}],
    ["statement_history", { id: "green" }],
  ] as const)
    assert.deepEqual(
      entriesOf(await ask(http, name, args)),
      entriesOf(await ask(local, name, args)),
    );
});

test("a new start answers the same, with and without its copy of the bucket", async () => {
  for (const item of SHED) await put(item);
  const client = await overHttp();
  assert.equal((await ask(client, "add_note", NOTE)).failed, false);
  const [held, items] = [await ask(client, "what_holds"), await since()];
  assert.equal(items.at(-1)?.text, NOTE.text);
  const cursor = cursorIn(held);
  const copied = async () => {
    const copy = await server.getWorker().getDurableObjectStorage("MEMORY", { name: "memory" });
    return (await copy.exec("SELECT path FROM copy")).length;
  };
  assert.equal(await copied(), items.length);

  await server.update(options);
  assert.deepEqual(entriesOf(await ask(await overHttp(), "what_holds")), entriesOf(held));
  const changed = await ask(await overHttp(), "what_changed", { since: cursor });
  assert.deepEqual([changed.failed, entriesOf(changed)], [false, []]);

  const copy = await server.getWorker().getDurableObjectStorage("MEMORY", { name: "memory" });
  await copy.exec("DELETE FROM copy");
  await server.update(options);
  assert.deepEqual(await since(), items);
  assert.equal(await copied(), items.length);
});

test("the bucket counts, and not the copy of it", async () => {
  const [message, decision] = said("green", 1) as [Item, Item];
  const files = await bucket();
  await files.put("record/redaction-key", "of the machine it came from");
  await put(message);
  await put(decision);
  const pathOf = async (id: string) =>
    (await pathsIn("record/items/")).find((path) => path.endsWith(`/${id}.md`)) ?? "";
  const [saved] = await since();
  assert.ok(saved);
  await files.put(await pathOf(message.id), toMarkdown({ ...saved, text: "put back" }));
  await files.delete(await pathOf(decision.id));
  await server.update(options);
  assert.deepEqual(await since(), [{ ...saved, text: "put back" }]);
});

test("an item is taken once, and given back in the order it came", async () => {
  const [first, second] = said("green", 1) as [Item, Item];
  assert.equal(await put(first), 201);
  const [saved] = await since();
  assert.equal(await put(first), 200);
  assert.equal(await put(second), 201);
  assert.deepEqual(untimed(await since()), untimed([first, second]));
  assert.deepEqual(untimed(await since(saved?.receivedAt)), untimed([second]));

  const wrong = { method: "PUT", body: toMarkdown(first), headers: FEEDER };
  assert.equal((await server.fetch("/v1/items/other", wrong)).status, 400);
});

test("an item sent again with other content takes the old one's place everywhere", async () => {
  for (const item of SHED) await put(item);
  const before = await since();
  const old = "The shed door is green.";
  const [message, decision] = said("green", 1, { text: "The door is [private:0123456789]." });
  assert.deepEqual([await put(message as Item), await put(decision as Item)], [200, 200]);
  assert.equal(await put({ ...(message as Item), id: "blue" }), 409);
  assert.equal(await put({ ...(decision as Item), text: `Use ghp_${"a1B2".repeat(9)}.` }), 422);

  const files = await bucket();
  const copy = await server.getWorker().getDurableObjectStorage("MEMORY", { name: "memory" });
  const history = async () =>
    (await ask(await overHttp(), "statement_history", { id: "blue" })).text;
  const kept = async () => [
    ...(await Promise.all((await pathsIn("")).map(async (at) => (await files.get(at))?.text()))),
    ...(await copy.exec<{ text: string }>("SELECT text FROM copy")).map(({ text }) => text),
    await history(),
  ];
  assert.ok(!(await kept()).join("\n").includes(old));
  const after = await since();
  assert.deepEqual(untimed(after), untimed([message, decision, ...SHED.slice(2)] as Item[]));
  const times = (items: Item[]) => items.map(({ receivedAt }) => receivedAt);
  assert.deepEqual(times(after), times(before));

  await server.update(options);
  assert.deepEqual(await since(), after);
  assert.ok((await history()).includes("[private:0123456789]"));
});

test("while it is off the tools give and save nothing, and items still come in", async () => {
  await (await bucket()).put("control/off", "");
  for (const item of SHED) assert.equal(await put(item), 201);
  const client = await overHttp();
  const calls = {
    what_holds: {},
    what_changed: { since: "" },
    statement_history: { id: "blue" },
    search_memory: { query: "door" },
    add_note: NOTE,
  };
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map(({ name }) => name),
    Object.keys(calls),
  );
  const answers = await Promise.all(Object.entries(calls).map((call) => ask(client, ...call)));
  assert.equal(new Set(answers.map(({ text }) => text)).size, 1);
  assert.doesNotMatch(answers[0]?.text ?? "", /\n|shed/);
  assert.deepEqual(untimed(await since()), untimed(SHED));
});

test("items that come at once are each received at a time of their own, after all before", async () => {
  // Received by a clock that was ahead of this one.
  const [early] = said("early", 1) as [Item];
  const ahead = "2999-01-01T00:00:00.000Z";
  await (await bucket()).put("record/ids/m-early", ahead);
  assert.equal(await put(early), 201);
  assert.deepEqual(await pathsIn("record/items/"), ["record/items/2999-01-01/m-early.md"]);
  await server.update(options);

  // A decision names its message, which takes longer to look up than nothing does.
  const many = Array.from({ length: 10 }, (_, n) => said(`n${n}`, 1).reverse()).flat();
  const client = await overHttp();
  const answers = await Promise.all(
    many.map(async (item) => {
      await put(item);
      return ask(client, "what_holds");
    }),
  );
  // Nothing was received before a cursor and stored after it, so each can still be used.
  for (const answer of answers)
    assert.equal((await ask(client, "what_changed", { since: cursorIn(answer) })).failed, false);
  const times = (await since()).map(({ receivedAt }) => receivedAt);
  assert.equal(times[0], ahead);
  assert.equal(new Set(times).size, many.length + 1);
});

test("what has a private value in it is refused and counted, and stands nowhere", async () => {
  const value = `ghp_${"a1B2".repeat(9)}`;
  const [message] = said("leak", 1, {}, { answering: `Use ${value}.` }) as [Item];
  assert.equal(await put(message), 422);
  const note = await ask(await overHttp(), "add_note", { ...NOTE, text: `It is ${value}.` });
  assert.equal(note.failed, true);
  assert.deepEqual(await since(), []);

  const { events, damaged } = await eventsIn();
  const refused = events.filter(({ kind }) => kind === "item_refused");
  assert.deepEqual(refused.map((one) => "item" in one && one.item).sort(), ["message", "note"]);
  assert.deepEqual(damaged, []);
  const files = await bucket();
  const texts = await Promise.all(
    (await pathsIn("")).map(async (path) => (await files.get(path))?.text()),
  );
  assert.doesNotMatch(JSON.stringify([texts, note, server.getLogs()]), new RegExp(value));
});

test("what the tools gave is counted, also when many are asked at once", async () => {
  for (const item of SHED) await put(item);
  const client = await overHttp();
  await Promise.all(Array.from({ length: 40 }, () => ask(client, "what_holds")));
  const served = (await eventsIn()).events.filter((event) => event.kind === "served");
  assert.deepEqual(
    served.map(({ decisions }) => decisions),
    Array(40).fill(["blue"]),
  );
});

test("whatever is wrong with a key, the answer is the same 401", async () => {
  const seen = async (path: string, headers: Record<string, string>, method = "GET") => {
    const body = method === "GET" ? undefined : toMarkdown(SHED[0] as Item);
    const answer = await server.fetch(path, { method, headers, body });
    const { date: _, ...rest } = Object.fromEntries(answer.headers);
    return [answer.status, rest, await answer.text()];
  };
  const refused = await seen("/other", {});
  assert.equal(refused[0], 401);
  assert.equal(refused[2], "");
  const wrong = [{}, bearer("feeder", "other"), bearer("nobody"), { Authorization: "Bearer x" }];
  for (const headers of wrong)
    for (const [path, method] of [
      ["/mcp", "POST"],
      ["/v1/items"],
      ["/v1/items/m-green", "PUT"],
      ["/v1/files"],
      ["/v1/changes"],
      ["/v1/digest"],
      ["/v1/files/control/off", "PUT"],
      ["/other", "POST"],
    ] as const)
      assert.deepEqual(await seen(path, headers, method), refused, path);
  assert.deepEqual(await seen("/v1/items", SESSION), refused);
  assert.deepEqual(await seen("/v1/items/m-green", SESSION, "PUT"), refused);
  assert.deepEqual(await seen("/v1/files/control/off", SESSION, "PUT"), refused);

  await server.update({
    workers: [workerWith(secrets(entry("feeder", "write")))],
  });
  assert.deepEqual(await seen("/mcp", SESSION, "POST"), refused);
  assert.deepEqual(await since(), []);
});

test("the page is there for the signed-in owner, and for nobody else", async () => {
  for (const item of SHED) await put(item);
  const others = [{}, SESSION, FEEDER, withToken(await access.sign({ email: "a@example.com" }))];
  for (const headers of others) {
    const front = await server.fetch("/", { headers });
    assert.equal(front.status, 401);
    assert.equal((await front.text()).replace(/<[^>]*>/g, ""), "Sign inSign in");
    const overview = await server.fetch("/page/overview", { headers });
    assert.deepEqual([overview.status, await overview.text()], [401, ""]);
  }

  const headers = withToken(await access.sign());
  const read = async (path: string) => (await server.fetch(path, { headers })).json();
  const { rows } = (await read("/page/decisions")) as Decisions;
  assert.deepEqual(rows.map(({ id }) => id).sort(), ["blue", "green"]);

  const summaries = await (await madeUp("some")).days("2000-01-01", "2999-01-01");
  const [before, summary] = [summaries[0], summaries.at(-1)];
  for (const one of [before, summary])
    await (await bucket()).put(`daily/${one?.day}.json`, JSON.stringify(one));
  const { on, trend } = (await read("/page/overview?range=2d")) as Overview;
  assert.deepEqual([on, trend.map(({ day }) => day)], [true, [summary?.day]]);
  for (const [name, from] of Object.entries(await readPageFiles())) {
    const path = name === "index.html" ? "/" : `/page/${name}`;
    const served = await (await server.fetch(path, { headers })).arrayBuffer();
    assert.deepEqual(new Uint8Array(served), new Uint8Array(Buffer.from(from)), name);
  }
});

test("the digest is there for any key, as text, with the page's address", async () => {
  for (const item of SHED) await put(item);
  const store = await madeUp("some");
  const summary = (await store.days("2000-01-01", "2999-01-01")).at(-1);
  const files = await bucket();
  await files.put(`daily/${summary?.day}.json`, JSON.stringify(summary));
  await files.put("daily/before.json", JSON.stringify(await store.before?.()));
  const read = async (query: string, headers = SESSION, method = "GET") => {
    const answer = await server.fetch(`/v1/digest${query}`, { method, headers });
    return {
      status: answer.status,
      type: answer.headers.get("content-type"),
      text: await answer.text(),
    };
  };
  const { origin } = (await server.listen()).url;
  const digest = await read(`?day=${summary?.day}`);
  assert.deepEqual([digest.status, digest.type], [200, "text/plain;charset=UTF-8"]);
  assert.ok(digest.text.includes(` of ${summary?.repeated.of} messages (`));
  assert.ok(digest.text.includes(", before 4.1)"));
  assert.ok(digest.text.endsWith(`\n${origin}/\n`));
  assert.doesNotMatch(digest.text, /shed|door|green|blue|-session/);
  assert.deepEqual(await read(`?day=${summary?.day}`, FEEDER), digest);
  assert.equal((await read("")).status, 200);
  assert.equal((await read("?day=today")).status, 400);
  assert.equal((await read("", SESSION, "POST")).status, 405);
  assert.equal((await read("", bearer("nobody"))).status, 401);
});

test("a tap is saved as a correction and the switch turns, from the page itself alone", async () => {
  for (const item of SHED) await put(item);
  const { origin } = (await server.listen()).url;
  const signedIn = withToken(await access.sign());
  const send = async (name: string, sent: object, headers: Record<string, string>) => {
    const type = { "Content-Type": "application/json" };
    const how = { method: "POST", headers: { ...type, ...headers }, body: JSON.stringify(sent) };
    return (await server.fetch(`/page/${name}`, how)).status;
  };
  const tap = { id: "tap-1", decision: "blue", says: "outdated", sampled: false };
  const corrections = async () =>
    (await since()).flatMap((item) =>
      item.kind === "correction" ? [[item.id, item.of, item.says, item.from]] : [],
    );

  for (const [headers, status] of [
    [{ Origin: origin }, 401],
    [signedIn, 403],
    [{ ...signedIn, Origin: "https://other.example" }, 403],
    [{ ...signedIn, Origin: "null" }, 403],
  ] as const) {
    assert.equal(await send("tap", tap, headers), status);
    assert.equal(await send("off", { off: true }, headers), status);
  }
  assert.deepEqual([await corrections(), await pathsIn("control/")], [[], []]);

  const page = { ...signedIn, Origin: origin };
  assert.equal(await send("tap", tap, page), 200);
  assert.deepEqual(await corrections(), [["tap-1", "blue", "outdated", "page"]]);
  for (const off of [true, false]) {
    assert.equal(await send("off", { off }, page), 200);
    assert.deepEqual(await pathsIn("control/"), off ? ["control/off"] : []);
  }
});

test("the feeder hears that something was said here, and the page that the feeder is there", async () => {
  for (const item of SHED) await put(item);
  const { url } = await server.listen();
  const connect = async (headers: Record<string, string>) => {
    const how = { headers } as object as string[];
    const socket = new WebSocket(new URL("/v1/changes", url).href, how);
    const heard: unknown[] = [];
    let next = () => {};
    socket.addEventListener("message", ({ data }) => {
      heard.push(data);
      next();
    });
    const isOpen = await new Promise((resolve) => {
      socket.addEventListener("open", () => resolve(true));
      socket.addEventListener("error", () => resolve(false));
    });
    const word = () => new Promise<void>((resolve) => (next = resolve));
    return { socket, heard, isOpen, word };
  };
  assert.equal((await connect(SESSION)).isOpen, false);
  const page = { ...withToken(await access.sign()), Origin: new URL("/", url).origin };
  const state = async () =>
    ((await (await server.fetch("/page/overview", { headers: page })).json()) as Overview).health
      .state;
  assert.equal(await state(), "empty");

  const { socket, heard, isOpen, word } = await connect(FEEDER);
  assert.equal(isOpen, true);
  assert.equal(await state(), "running");
  const send = (name: string, sent: object) =>
    server.fetch(`/page/${name}`, {
      ...{ method: "POST", body: JSON.stringify(sent) },
      headers: { ...page, "Content-Type": "application/json" },
    });
  const client = await overHttp();
  // What the feeder itself sends is no news to it.
  await put(said("red", 3)[0] as Item);
  for (const say of [
    () => send("off", { off: true }),
    () => send("off", { off: false }),
    () => send("tap", { id: "tap-1", decision: "blue", says: "outdated", sampled: false }),
    () => ask(client, "what_holds"),
  ]) {
    const before = heard.length;
    const told = word();
    await say();
    await told;
    assert.deepEqual(heard.slice(before), ["changed"]);
  }
  const answered = word();
  socket.send("ping");
  await answered;
  assert.equal(heard.at(-1), "pong");
  const closed = new Promise((resolve) => socket.addEventListener("close", resolve));
  socket.close();
  await closed;
  assert.equal(await state(), "empty");
});

test("it says whether it is ready and nothing else", async () => {
  const health = async (headers = {}) => {
    const answer = await server.fetch("/healthz", { headers });
    return [answer.status, await answer.text()];
  };
  assert.deepEqual(await health(SESSION), [200, ""]);
  await (await bucket()).put("record/items/2031-04-01/fern.md", "fern");
  await server.update(options);
  assert.deepEqual(await health(SESSION), [503, ""]);
  // Without a key the record is not looked at.
  assert.deepEqual(await health(), [200, ""]);
  assert.deepEqual(await health(bearer("other")), [200, ""]);
  // Whoever is not signed in does not learn it from the page.
  assert.equal((await server.fetch("/page/overview")).status, 401);
  assert.doesNotMatch(JSON.stringify(server.getLogs()), /fern/);
});

test("connected switches survive offline taps and apply on the computer", async (t) => {
  const settings = await mkdtemp(join(tmpdir(), "panel-"));
  t.after(() => rm(settings, { recursive: true }));
  const { url } = await server.listen();
  const owner = withToken(await access.sign());
  const settingsOf = async () =>
    (await (await server.fetch("/page/settings", { headers: owner })).json()) as Settings;
  const turn = async (id: string, on: boolean) =>
    server.fetch("/page/session", {
      method: "POST",
      headers: { ...owner, Origin: url.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id, on }),
    });
  assert.equal((await turn("a", true)).status, 404);
  assert.equal(
    (await server.fetch("/v1/sessions", { method: "POST", headers: SESSION })).status,
    401,
  );
  await link(settings, "a", true);
  const logs = join(settings, "logs");
  await mkdir(logs);
  await writeFile(join(logs, "a.jsonl"), "{}\n");
  const env = {
    PATH: process.env.PATH,
    GROVEMEMORY_DIR: join(settings, "record"),
    GROVEMEMORY_CONFIG_DIR: settings,
    CLAUDE_CODE_SESSION_ID: "a",
  };
  const record = openRecord(env, testRedactor());
  for (const { receivedAt: _, ...item } of SHED) await record.add(item);
  const checkComputer = (on: boolean) => {
    const run = (script: string, arg: string) =>
      spawnSync(process.execPath, ["src/" + script + ".ts", arg], {
        env,
        encoding: "utf8",
        input: JSON.stringify({
          session_id: "a",
          hook_event_name: "SessionStart",
          source: "startup",
        }),
      });
    const prompt = run("hook", logs);
    const tool = run("session", "what_holds");
    assert.equal(prompt.status, 0, prompt.stderr);
    assert.equal(tool.status, on ? 0 : 1, tool.stderr);
    if (on) {
      assert.match(prompt.stdout, /what_holds/);
      assert.match(tool.stdout, /The shed door is blue/);
    } else {
      assert.deepEqual([prompt.stdout, tool.stdout], ["", ""]);
      assert.match(tool.stderr, /switched GroveMemory off/);
    }
  };
  const stop = new AbortController().signal;
  const feeder = openServer(settings, {
    GROVEMEMORY_SERVER: url.origin,
    GROVEMEMORY_SERVER_KEY: keyOf("feeder"),
  });
  assert.ok(feeder);
  const sync = async () =>
    new Sync().run({
      ask: await feeder.ask(stop),
      record,
      settings,
      now: new Date(),
      mostUsd: 4,
      judgingLimit: 0.35,
      receive: true,
      all: true,
      note: async () => {},
      stop,
      isAsked: () => false,
      fail: async (error) => {
        throw error;
      },
    });
  await sync();
  const initial = await settingsOf();
  assert.deepEqual(
    initial.sessions.map((one) => [one.id, one.on, one.pending]),
    [["a", true, false]],
  );
  assert.equal(initial.limit, 4);
  assert.equal(initial.judgingLimit, 0.35);
  const headers = { ...SESSION, "GroveMemory-Session": "a" };
  const client = await overHttp(headers);
  const other = await overHttp();
  t.after(async () => {
    await client.close();
    await other.close();
  });
  for (const on of [false, true]) {
    assert.equal((await turn("a", on)).status, 200);
    const saved = (await settingsOf()).sessions[0];
    assert.deepEqual([saved?.on, saved?.pending], [on, true]);
    checkComputer(!on);
    assert.equal(!!cursorIn(await ask(client, "what_holds")), on);
    assert.ok(cursorIn(await ask(other, "what_holds")));
    await sync();
    checkComputer(on);
    assert.equal((await settingsOf()).sessions[0]?.pending, false);
  }
  await link(settings, "a", false);
  await sync();
  assert.deepEqual((await settingsOf()).sessions, []);
  assert.equal((await turn("a", true)).status, 404);
});

test("only feeders requesting the extended listing format receive versioned Markdown", async () => {
  const [first] = said("green", 1);
  assert.ok(first);
  const path = `/v1/items/${first.id}`;
  const body = toMarkdown(first).replace("version: 1\n", "");
  assert.equal((await server.fetch(path, { method: "PUT", headers: FEEDER, body })).status, 201);
  const legacy = await (await server.fetch(path, { headers: FEEDER })).text();
  assert.doesNotMatch(legacy, /^version:/m);
  const headers = { ...FEEDER, "GroveMemory-Skipped": "1" };
  const current = await (await server.fetch(path, { headers })).text();
  assert.equal(current, toMarkdown(fromMarkdown(legacy)));
  assert.match(current, /^version: 1$/m);
});

test("Activity asks the connected record for redacted previews only for an owner", async (t) => {
  const id = crypto.randomUUID();
  assert.equal(
    await (
      await server.fetch("/v1/files/record-id", { method: "PUT", headers: FEEDER, body: id })
    ).text(),
    id,
  );
  const summary = (await (await madeUp("some")).days("2000-01-01", "2999-01-01")).at(-1);
  assert.ok(summary);
  await (await bucket()).put("daily/" + summary.day + ".json", JSON.stringify(summary));
  const { url } = await server.listen();
  const socket = new WebSocket(new URL("/v1/changes", url).href, {
    headers: { ...FEEDER, "GroveMemory-Searches": id },
  } as object as string[]);
  t.after(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", reject);
  });
  const requests: string[][] = [];
  socket.addEventListener("message", ({ data }) => {
    if (typeof data !== "string" || !data.startsWith("{")) return;
    const { request, ids } = JSON.parse(data);
    requests.push(ids);
    if (requests.length === 1)
      setTimeout(
        () => socket.send(JSON.stringify({ request, words: ["ferry prices", null] })),
        800,
      );
  });
  assert.equal((await server.fetch("/page/feed", { headers: FEEDER })).status, 401);
  const headers = withToken(await access.sign());
  const response = await server.fetch("/page/feed", { headers });
  const { entries } = (await response.json()) as import("../../src/page-data.ts").Feed;
  const ids = entries.flatMap((e) => (e.search ? [e.search] : []));
  const missing = crypto.randomUUID();
  const preview = (auth: Record<string, string>) =>
    server.fetch("/page/previews", {
      method: "POST",
      headers: { ...auth, Origin: url.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [...ids, missing] }),
    });
  assert.equal((await preview(FEEDER)).status, 401);
  const result = await preview(headers);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { [ids[0] ?? ""]: "ferry prices" });
  assert.deepEqual(requests, [["12345678-1234-4000-8000-123456789012", missing]]);
  // A connected feeder that never replies leaves the page usable.
  assert.deepEqual(await (await preview(headers)).json(), {});
  assert.equal(requests.length, 2);
});

test("timed decision uses the newest daily summary zone over HTTP", async () => {
  for (const item of said("dock", 1, {
    lasts: "until",
    until: "a few hours",
    untilAt: "2099-01-01T18:40:00.000Z",
  }))
    assert.equal(await put(item), 201);
  const client = await overHttp();
  assert.match((await ask(client, "what_holds")).text, /until Jan 1, 2099, 6:40 PM UTC/);
  const store = await madeUp("some", new Date(), "America/Los_Angeles");
  const latest = (await store.days("2000-01-01", "2999-01-01")).at(-1);
  assert.ok(latest);
  await (await bucket()).put(`daily/${latest.day}.json`, JSON.stringify(latest));
  assert.match((await ask(client, "what_holds")).text, /until Jan 1, 2099, 10:40 AM PST/);
});
