import assert from "node:assert/strict";
import { test } from "node:test";
import { listText, toText, writing } from "../src/answer-text.ts";
import { view } from "../src/answers.ts";
import { lookAtGitHub, repositoriesOf } from "../src/events.ts";
import { READERS } from "../src/evidence.ts";
import { Progress, Stopped } from "../src/failure.ts";
import { happenedOn } from "../src/github.ts";
import type { DayOnGitHub, Decision, Item, Message } from "../src/items.ts";
import { MemoryRecord } from "../src/record.ts";
import { isListed, standings } from "../src/view.ts";
import { day, said } from "./helpers/items.ts";
import { type Script, scripted } from "./helpers/models.ts";
import { recordOf, recordWith } from "./helpers/record.ts";
import { testRedactor } from "./helpers/redactor.ts";

type Event = DayOnGitHub["events"][number];
const SHED = { address: "robin/shed", id: "1" };
const BOAT = { address: "robin/boat", id: "2" };
const REPOSITORIES = new Map([
  ["shed", SHED],
  ["boat", BOAT],
]);
const wait = (more: Partial<Decision> = {}, from: Partial<Message> = {}) =>
  said(
    "wait",
    1,
    {
      ...{ lasts: "until", until: "the new hinges are in", holdsBack: true, applies: ["shed"] },
      ...(more as object),
    },
    from,
  );
const event = (more: Partial<Event> = {}): Event => ({
  ...{ what: "pull request", which: "#3", title: "New hinges", became: "merged", at: day(2) },
  ...more,
});

/** Looks at GitHub, which has these events, by repository and day. */
async function look(
  items: Item[],
  has: Record<string, Event[]>,
  {
    answers = {},
    github = { wait: "New hinges" },
    now = day(4),
    fails,
  }: Pick<Script, "answers" | "github"> & { now?: string; fails?: Error } = {},
) {
  const record = await recordOf(...items);
  const { models, asked } = scripted({ writes: {}, github, answers });
  if (fails) models.answer = async () => Promise.reject(fails);
  const reads: string[] = [];
  let isSilent = false;
  const happened = async (address: string, day: string) => {
    reads.push(`${address} ${day.slice(8)}`);
    if (isSilent) throw Object.assign(new Error("spawn gh"), { syscall: "spawn gh" });
    return has[`${address} ${day.slice(8)}`] ?? [];
  };
  const progress = new Progress(3);
  const run = (at = now) =>
    lookAtGitHub(record, models, REPOSITORIES, happened, { now: at, progress });
  const listed = async () =>
    [...standings(await record.items(), { now }).values()]
      .filter(isListed)
      .map(({ decision }) => decision.id);
  const silence = (silent: boolean) => {
    isSilent = silent;
  };
  return { record, run, asked, reads, listed, silence, progress };
}

test("work that was merged, closed as done or released ends what waits for it, once it is checked", async () => {
  for (const more of [
    {},
    { what: "issue", became: "completed" },
    { what: "release", which: "v2", became: "released" },
  ] as Partial<Event>[]) {
    const { run, listed, asked } = await look(wait(), { "robin/shed 02": [event(more)] });
    await run();
    assert.deepEqual(await listed(), []);
    assert.deepEqual(
      asked.map(({ model }) => model),
      [READERS.reader, READERS.checker],
    );
  }
});

test("what the readers do not agree on, or cannot tell, leaves the decision as it was", async () => {
  for (const third of ["no", "unclear"] as const) {
    const answers: Script["answers"] = { [READERS.checker]: "no", [READERS.third]: third };
    const { run, listed, record } = await look(
      wait(),
      { "robin/shed 02": [event()] },
      { answers, now: day(3) },
    );
    await run();
    assert.deepEqual(await listed(), ["wait"]);
    assert.equal(standings(await record.items(), { now: day(3) }).get("wait")?.state, "holds");
  }
});

test("work that was given up, and what was done before the decision, ends nothing", async () => {
  for (const more of [
    { became: "not merged" },
    { what: "issue", became: "not planned" },
    { what: "issue", became: "duplicate" },
    { at: "2031-04-01T08:00:00.000Z" },
  ] as Partial<Event>[]) {
    const { run, listed, asked } = await look(wait(), {
      [more.at ? "robin/shed 01" : "robin/shed 02"]: [event(more)],
    });
    await run();
    assert.deepEqual(await listed(), ["wait"]);
    assert.equal(asked.length, 0);
  }
  // On a day when something else was done, no model hears of it.
  const both = [event({ became: "not merged" }), event({ which: "#4", title: "A lamp" })];
  const other = await look(wait(), { "robin/shed 02": both });
  await other.run();
  assert.deepEqual(
    other.asked[0]?.input.events.map(({ title }: { title: string }) => title),
    ["A lamp"],
  );
  // Also when a model points at it because something later was done that day.
  const early = event({ at: "2031-04-01T08:00:00.000Z" });
  const later = event({ which: "#4", title: "A lamp", at: "2031-04-01T10:00:00.000Z" });
  const { run, listed } = await look(
    [...wait(), ...said("other", 1, { lasts: "until", until: "x", applies: ["shed"] })].map(
      (one) => (one.id.endsWith("other") ? { ...one, saidAt: "2031-04-01T07:00:00.000Z" } : one),
    ) as Item[],
    { "robin/shed 01": [early, later] },
  );
  await run();
  assert.ok((await listed()).includes("wait"));
});

test("each day that is over is asked about once for a repository, and read once", async () => {
  const items = [...wait(), ...said("two", 1, { lasts: "until", until: "x", applies: ["shed"] })];
  const { run, reads, asked } = await look(
    items,
    { "robin/shed 02": [event()], "robin/shed 04": [event({ at: day(4) })] },
    { github: {} },
  );
  await run(day(4));
  assert.deepEqual(reads, ["robin/shed 01", "robin/shed 02", "robin/shed 03"]);
  assert.equal(asked.length, 1);
  await run(day(4));
  assert.deepEqual([reads.length, asked.length], [3, 1]);
  await run(day(5));
  assert.deepEqual([reads.length, asked.length], [4, 2]);
});

test("what has ended is not asked about on a later day", async () => {
  const { run, reads } = await look(wait(), { "robin/shed 02": [event()] }, { now: day(6) });
  await run();
  assert.deepEqual(reads, ["robin/shed 01", "robin/shed 02"]);
});

test("without an answer from GitHub nothing ends, little is asked, and the next run asks again", async () => {
  const items = wait({ applies: ["shed", "boat"] });
  const { run, listed, reads, silence, progress } = await look(items, {
    "robin/boat 02": [event()],
  });
  silence(true);
  await run();
  assert.deepEqual(await listed(), ["wait"]);
  assert.deepEqual(reads, ["robin/shed 01", "robin/boat 01"]);
  assert.equal(progress.again, 2);
  silence(false);
  await run();
  assert.deepEqual(await listed(), []);
});

test("a decision goes by the projects it is about or names, or by those of its message", async () => {
  const places = async (more: Partial<Decision>, from: Partial<Message> = {}) => {
    const { run, reads } = await look(wait(more, from), {}, { now: day(2) });
    await run();
    return reads.map((read) => read.replace(" 01", ""));
  };
  const former = { renamed: [{ was: "barge", now: "boat" }] };
  assert.deepEqual(await places({}), ["robin/shed"]);
  assert.deepEqual(await places({ until: "Boat 2 is out" }), ["robin/shed", "robin/boat"]);
  assert.deepEqual(await places({ until: "the barge is out" }, former), [
    "robin/shed",
    "robin/boat",
  ]);
  assert.deepEqual(await places({ until: "the boathouse is dry" }), ["robin/shed"]);
  assert.deepEqual(await places({ applies: "unknown" }, { worked: ["boat", "shed"] }), [
    "robin/boat",
  ]);
  assert.deepEqual(await places({ applies: ["garden"] }), []);
});

test("the readers see what was done after the decision, in its order, and the branch it went to", async () => {
  const at = (hour: string) => `2031-04-01T${hour}:00:00.000Z`;
  const { run, asked } = await look(wait({ applies: ["shed", "boat"] }), {
    "robin/shed 01": [
      event({ title: "Before", at: at("08") }),
      event({ title: "Third", at: at("12") }),
    ],
    "robin/boat 01": [
      event({ title: "First", at: at("10"), into: { branch: "main", isDefault: true } }),
      event({ title: "Second", at: at("11"), into: { branch: "try", isDefault: false } }),
    ],
  });
  await run(day(2));
  const [read] = asked;
  assert.deepEqual(
    read?.input.events.map((one: Record<string, unknown>) => [
      one.title,
      one.into,
      one.isDefaultBranch,
    ]),
    [
      ["First", "main", true],
      ["Second", "try", false],
      ["Third", undefined, undefined],
    ],
  );
});

test("a day that can't be saved is counted, the later ones go on, and the next run tries it again", async () => {
  const { run, record, reads, progress, listed } = await look(wait(), {
    "robin/shed 03": [event({ at: day(3) })],
  });
  const add = record.add.bind(record);
  record.add = async (item) => {
    if (item.id.endsWith("-2031-04-02")) throw new Error("It has text that no file can keep.");
    return add(item);
  };
  await run();
  assert.deepEqual(reads, ["robin/shed 01", "robin/shed 02", "robin/shed 03"]);
  assert.deepEqual([progress.again, await listed()], [1, []]);
});

test("a spent limit stops the run, when a day is saved and when it is read", async () => {
  for (const kind of ["events", "evidence"]) {
    const { run, record, reads } = await look(wait(), { "robin/shed 02": [event()] });
    const add = record.add.bind(record);
    record.add = async (item) => {
      if (item.kind === kind) throw new Stopped("The limit is reached.");
      return add(item);
    };
    await assert.rejects(run(), Stopped);
    assert.equal(reads.length, kind === "events" ? 1 : 2);
  }
});

test("a reader that fails is counted, and nothing ends", async () => {
  const { run, listed, progress } = await look(
    wait(),
    { "robin/shed 02": [event()] },
    { fails: new Error("no answer") },
  );
  await run();
  assert.deepEqual(progress.givenUp(), { Error: 1 });
  assert.deepEqual(await listed(), ["wait"]);
});

test("a repository that was renamed is not asked about its past days again", async () => {
  const { record, run, reads } = await look(wait(), {});
  await run(day(3));
  const repositories = new Map([["shed", { ...SHED, address: "robin/hut" }]]);
  const happened = async (address: string, day: string) => {
    reads.push(`${address} ${day.slice(8)}`);
    return [];
  };
  await lookAtGitHub(record, scripted({ writes: {} }).models, repositories, happened, {
    now: day(4),
  });
  assert.deepEqual(reads, ["robin/shed 01", "robin/shed 02", "robin/hut 03"]);
});

test("the readers see what the session replied, which can name what was filed", async () => {
  const next = said("next", 2, {}, { answering: "Filed as #3." }).slice(0, 1);
  const { run, asked } = await look([...wait(), ...next], { "robin/shed 02": [event()] });
  await run();
  const [read, check] = asked;
  assert.equal(read?.input.decisions[0].reply, "Filed as #3.");
  assert.equal(check?.input.claims[0].reply, "Filed as #3.");
});

test("what is to be done once its event has happened stays as due, until that is done too", async () => {
  const has = {
    "robin/shed 02": [event()],
    "robin/shed 03": [event({ which: "#5", title: "Old hinges sold", at: day(3) })],
  };
  const script = {
    github: { wait: ["New hinges", "Old hinges sold"] },
    answers: { [READERS.checker]: ["due", "yes"] as ("due" | "yes")[] },
  };
  const { run, listed, record, asked } = await look(wait({ holdsBack: false }), has, script);
  await run(day(3));
  assert.deepEqual(await listed(), ["wait"]);
  const entry = view(await record.items(), undefined, undefined, day(4)).entries.get("wait");
  assert.partialDeepStrictEqual(entry, { state: "holds", due: { saidAt: day(2) } });
  assert.ok(entry && listText([entry]).includes("https://github.com/robin/shed/pull/3"));
  // From then on the question is whether it is done, and only what came later can show that.
  await run(day(4));
  const [first, second] = asked.filter(({ what }) => what === "github");
  assert.notEqual(second?.input.decisions[0].until, first?.input.decisions[0].until);
  assert.equal(second?.input.decisions[0].made, day(2).slice(0, 16));
  assert.deepEqual(await listed(), []);
});

test("an issue opened again on a day that is asked for anyway is not done, until it is closed again", async () => {
  const closed = { what: "issue", became: "completed" } as const;
  const other = said("other", 1, { lasts: "until", until: "x", applies: ["shed"] });
  for (const answer of ["yes", "due"] as const) {
    const { run, record, listed } = await look(
      [...wait(), ...other],
      {
        "robin/shed 02": [event(closed)],
        "robin/shed 03": [event({ ...closed, became: "reopened", at: day(3) })],
        "robin/shed 05": [event({ ...closed, at: day(5) })],
      },
      { answers: { [READERS.checker]: [answer, "yes"] }, now: day(6) },
    );
    await run(day(4));
    const waits = standings(await record.items(), { now: day(4) }).get("wait");
    assert.partialDeepStrictEqual(waits, { state: "holds", shown: { became: "open", at: day(3) } });
    assert.equal(waits?.due, undefined);
    await run(day(6));
    assert.ok(!(await listed()).includes("wait"));
  }
});

test("a project that is two repositories, or one and something GitHub does not know, is left out", () => {
  const found: [string, typeof SHED | undefined][] = [
    ...([
      ["shed", SHED],
      ["boat", BOAT],
      ["shed", { ...SHED }],
    ] as [string, typeof SHED][]),
    ["boat", { address: "sasha/boat", id: "3" }],
    // GitHub doesn't know the other one, or it is only a folder here.
    ...([
      ["gate", { address: "robin/gate", id: "4" }],
      ["gate", undefined],
    ] as [string, typeof SHED][]),
    ["pier", undefined],
  ];
  assert.deepEqual([...repositoriesOf(found)], [["shed", SHED]]);
});

test("what ended a decision is kept with its time and link, and its history shows them", async () => {
  const { run, record } = await look(wait(), { "robin/shed 02": [event()] });
  await run();
  const items = await record.items();
  const shown = standings(items).get("wait")?.shown;
  assert.partialDeepStrictEqual(shown, {
    ...{ became: "happened", at: day(2) },
    entry: { whose: "github", link: "https://github.com/robin/shed/pull/3" },
  });
  const entry = view(items).entries.get("wait");
  assert.ok(entry && toText(entry, writing(items, true)).includes("robin/shed/pull/3"));
  // Before that day was over nobody had it from GitHub.
  assert.equal(standings(items, { at: day(1) }).get("wait")?.state, "holds");
});

test("a name in a title is taken out before a model reads what happened", async () => {
  const files = new Map<string, string>();
  const record = new MemoryRecord(
    {
      create: async (path, text) => !files.has(path) && Boolean(files.set(path, text)),
      replace: async (path, text) => void files.set(path, text),
      append: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
      remove: async (path) => void files.delete(path),
      read: async (path) => files.get(path),
      list: async (folder) => [...files.keys()].filter((path) => path.startsWith(folder)),
    },
    testRedactor({ names: ["Sasha Quill"] }),
  );
  for (const { receivedAt: _, ...item } of wait()) await record.add(item);
  const { models, asked } = scripted({ writes: {} });
  const happened = async () => [event({ title: "Hinges for Sasha Quill" })];
  await lookAtGitHub(record, models, REPOSITORIES, happened, { now: day(3) });
  assert.ok(asked.length);
  assert.ok(!JSON.stringify(asked.map(({ input }) => input)).includes("Quill"));
});

test("outsider issues, titles and merges never reach redaction, evidence or answers", async () => {
  const member = { __typename: "User", login: "robin" };
  const outsider = { __typename: "User", login: "visitor" };
  const issue = (number: number, author = outsider, actor = member) => ({
    __typename: "Issue",
    number,
    title: "Outsider hinges " + number,
    closedAt: day(2),
    stateReason: "COMPLETED",
    repository: { id: "shed" },
    author,
    authorAssociation: author === member ? "OWNER" : "NONE",
    closures: { nodes: [{ actor }] },
    renames: { totalCount: 0, filteredCount: 0, nodes: [] },
  });
  const nodes = [
    issue(51, outsider, outsider),
    issue(52),
    issue(55, member, outsider),
    {
      ...issue(53, member),
      renames: {
        totalCount: 1,
        filteredCount: 1,
        nodes: [{ actor: outsider, currentTitle: "Outsider hinges 53" }],
      },
    },
    {
      ...issue(54),
      __typename: "PullRequest",
      merged: true,
      mergedBy: member,
      baseRefName: "main",
    },
  ];
  const pageInfo = { hasNextPage: false, endCursor: null };
  const happened = happenedOn(
    async () => ({
      data: {
        search: { pageInfo, nodes },
        reopened: { nodes: [] },
        repository: {
          id: "shed",
          owner: member,
          defaultBranchRef: { name: "main" },
          releases: { pageInfo, nodes: [] },
        },
      },
    }),
    async () => false,
  );
  const seen: string[] = [];
  const record = await recordWith(
    testRedactor({
      names: async (text) => {
        seen.push(text);
        return [];
      },
    }),
    ...wait(),
  );
  const { models, asked } = scripted({ writes: {}, github: { wait: "Outsider hinges 52" } });
  await lookAtGitHub(record, models, new Map([["shed", SHED]]), happened, { now: day(3) });
  const items = await record.items();
  assert.deepEqual(
    items.filter((item) => item.kind === "events").map((item) => item.events),
    [[], []],
  );
  assert.deepEqual(asked, []);
  const entry = view(items, undefined, undefined, day(3)).entries.get("wait");
  assert.ok(entry);
  assert.equal(entry.state, "holds");
  assert.doesNotMatch(
    JSON.stringify([items, seen, entry, listText([entry]), toText(entry, writing(items, true))]),
    /Outsider hinges|github\.com\/robin\/shed\//,
  );
});
