import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { happenedOn } from "../src/github.ts";

async function settings(t: TestContext, ...bots: string[]) {
  const folder = await mkdtemp(join(tmpdir(), "github-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  if (bots.length) await writeFile(join(folder, "github-bots.txt"), bots.join("\n"));
  return folder;
}

const owner = { __typename: "User", login: "robin" };
const origin = {
  author: owner,
  authorAssociation: "OWNER",
  repository: { id: "shed" },
  renames: { totalCount: 0, filteredCount: 0, nodes: [] },
  closures: { nodes: [{ actor: owner }] },
};
const DAY = "2031-04-02";
const at = (hour: string, day = DAY) => `${day}T${hour}:00:00Z`;
type Page = {
  closed?: object[];
  releases?: object[];
  reopened?: object[];
  more?: [closed: boolean, releases: boolean];
};
/** An answer of GitHub, whose pages end at the cursors `c1` and `r1`, `c2` and `r2`. */
const page = (
  n: number,
  { closed = [], releases = [], reopened = [], more = [false, false] }: Page,
) => ({
  data: {
    search: {
      pageInfo: { hasNextPage: more[0], endCursor: closed.length ? `c${n}` : null },
      nodes: closed,
    },
    reopened: { nodes: reopened },
    repository: {
      id: "shed",
      owner,
      defaultBranchRef: { name: "main" },
      releases: {
        pageInfo: { hasNextPage: more[1], endCursor: releases.length ? `r${n}` : null },
        nodes: releases,
      },
    },
  },
});
const issue = (number: number, stateReason: string | null, closedAt: string | null = at("10")) => ({
  ...origin,
  ...{ __typename: "Issue", number, title: `Issue ${number}`, closedAt, stateReason },
});
const pull = (number: number, merged: boolean, baseRefName = "main") => ({
  ...origin,
  ...{ __typename: "PullRequest", number, title: `Pull ${number}`, closedAt: at("11"), merged },
  mergedBy: merged ? owner : null,
  baseRefName,
});
const release = (tagName: string, publishedAt: string | null, createdAt = publishedAt) => ({
  author: owner,
  updatedAt: createdAt,
  ...{ tagName, name: null, createdAt, publishedAt, isPrerelease: tagName.includes("rc") },
});

test("a day has what was merged, closed with GitHub's reason and released, and only that", async () => {
  const closed = [
    ...[pull(3, true), pull(4, false), issue(5, "COMPLETED"), issue(6, "NOT_PLANNED")],
    // Opened again since.
    issue(7, "REOPENED", null),
  ];
  const releases = [
    ...[release("v3", at("09", "2031-04-03")), release("v2", at("12")), release("v2-rc", at("08"))],
    ...[release("draft", null, at("07")), release("v1", at("12", "2031-04-01"))],
  ];
  const events = await happenedOn(async () => page(1, { closed, releases }))("robin/shed", DAY);
  assert.deepEqual(
    events.map(({ which, became }) => [which, became]),
    [
      ["v2-rc", "pre-released"],
      ["#5", "completed"],
      ["#6", "not planned"],
      ["#3", "merged"],
      ["#4", "not merged"],
      ["v2", "released"],
    ],
  );
});

test("a merge has its branch, and whether that is the default one", async () => {
  const closed = [pull(3, true), pull(4, true, "try"), pull(5, false)];
  const events = await happenedOn(async () => page(1, { closed }))("robin/shed", DAY);
  assert.deepEqual(
    events.map(({ into }) => into),
    [{ branch: "main", isDefault: true }, { branch: "try", isDefault: false }, undefined],
  );
});

test("a day has the issues opened again on it, once, whatever else it takes to read it", async () => {
  const open = (number: number, ...times: string[]) => ({
    ...origin,
    ...{ number, title: `Issue ${number}` },
    timelineItems: { nodes: times.map((createdAt) => ({ createdAt, actor: owner })) },
  });
  const reopened = [open(7, at("13")), open(8, at("13", "2031-04-03")), open(9)];
  let reads = 0;
  const events = await happenedOn(async () =>
    page(++reads, { closed: [pull(reads, true)], reopened, more: [reads === 1, false] }),
  )("robin/shed", DAY);
  assert.deepEqual(
    events.map(({ which, became }) => [which, became]),
    [
      ["#1", "merged"],
      ["#2", "merged"],
      ["#7", "reopened"],
    ],
  );
});

test("a day is one read, and another only while more of that day can be left", async () => {
  const asked: object[] = [];
  const answers = [
    page(1, { closed: [pull(1, true)], releases: [release("v1", at("12"))], more: [true, true] }),
    page(2, { closed: [pull(2, true)], releases: [release("v0", at("12", "2031-04-01"))] }),
  ];
  const ask = async ({ query: _, ...variables }: Record<string, string>) => {
    asked.push(variables);
    return answers[asked.length - 1];
  };
  const events = await happenedOn(ask)("robin/shed", DAY);
  assert.deepEqual(
    events.map(({ which }) => which),
    ["#1", "#2", "v1"],
  );
  const closed = `repo:robin/shed closed:${DAY}T00:00:00Z..${DAY}T23:59:59Z`;
  const open = `repo:robin/shed is:issue is:open updated:>=${DAY}T00:00:00Z sort:updated-asc`;
  const first = { owner: "robin", name: "shed", closed, open };
  assert.deepEqual(asked, [first, { ...first, after: "c1", older: "r1" }]);
  // One with nothing closed goes on with the releases alone.
  answers.push(page(3, { releases: [release("v9", at("12"))], more: [false, true] }), page(4, {}));
  await happenedOn(ask)("robin/shed", DAY);
  assert.deepEqual(asked.slice(2), [first, { ...first, older: "r3" }]);
  // Older releases are left alone.
  let reads = 0;
  const releases = [release("v0", at("12", "2031-04-01"))];
  await happenedOn(async () => page(++reads, { releases, more: [false, true] }))("a/b", DAY);
  assert.equal(reads, 1);
});

test("an answer without the repository is no answer", async () => {
  const nothing = { data: { ...page(1, {}).data, repository: null } };
  await assert.rejects(happenedOn(async () => nothing)("robin/shed", DAY));
});

test("trusted actors must account for authors, titles, actions and published releases", async (t) => {
  const stranger = { __typename: "User", login: "guest" };
  const helper = { __typename: "User", login: "helper" };
  const bot = { __typename: "Bot", login: "builder" };
  const rename = (actor: unknown, currentTitle: string) => ({
    totalCount: 1,
    filteredCount: 1,
    nodes: [{ actor, currentTitle }],
  });
  const closed = [
    { ...issue(1, null), author: null },
    { ...issue(2, null), closures: { nodes: [{ actor: null }] } },
    { ...issue(3, null), renames: rename(null, "Issue 3") },
    { ...issue(4, null), renames: null },
    {
      ...issue(5, null),
      author: helper,
      authorAssociation: "MEMBER",
      renames: rename(helper, "Issue 5"),
    },
    { ...pull(6, true), mergedBy: stranger },
    { ...pull(7, true), mergedBy: null },
    { ...pull(8, true), renames: rename(stranger, "Pull 8") },
    { ...pull(9, true), mergedBy: helper },
    { ...pull(10, true), author: bot, authorAssociation: "NONE", mergedBy: bot },
    { ...pull(11, true), author: { ...bot, login: "other" } },
    { ...pull(12, true), renames: { totalCount: 1, filteredCount: 1, nodes: [] } },
    { ...pull(13, true), repository: { id: "elsewhere" } },
    { ...issue(14, null), closures: { nodes: [{ actor: stranger }] } },
    { ...issue(15, null), author: helper, authorAssociation: "COLLABORATOR" },
  ];
  const releases = [
    { ...release("v1", at("12")), author: stranger },
    { ...release("v2", at("12")), author: null },
    { ...release("v3", at("12")), updatedAt: at("13") },
    release("v4", at("12"), at("10")),
    { ...release("v5", at("12")), author: helper },
  ];
  const reopened = [
    { ...issue(16, null), timelineItems: { nodes: [{ createdAt: at("13"), actor: stranger }] } },
  ];
  const read = async (path: string) => path === "repos/robin/shed/collaborators/helper";
  const ask = async () => page(1, { closed, reopened, releases });
  const events = await happenedOn(
    ask,
    read,
    await settings(t, "builder", "other"),
  )("robin/shed", DAY);
  assert.deepEqual(
    events.map((e) => e.which),
    ["#5", "#15", "#9", "#10", "#11", "v3", "v4", "v5"],
  );
});

test("denied lookups leave trusted organization events intact", async (t) => {
  const answer = page(1, {
    closed: [
      {
        ...pull(1, true),
        author: { __typename: "Bot", login: "builder" },
        authorAssociation: "NONE",
      },
      {
        ...issue(4, null),
        author: { __typename: "User", login: "guest" },
        authorAssociation: "NONE",
      },
      issue(5, null),
    ],
  });
  answer.data.repository.owner = { __typename: "Organization", login: "team" };
  const read = async (path: string) => {
    if (path === "repos/team/shed/collaborators/robin") return true;
    throw Object.assign(new Error(), { stdout: '{"status":"403","message":"Forbidden"}' });
  };
  const ask = async () => answer;
  const events = await happenedOn(ask, read, await settings(t, "builder"))("team/shed", DAY);
  assert.deepEqual(
    events.map((event) => event.which),
    ["#5", "#1"],
  );
  for (const status of ["403", "429", "503"]) {
    const failure = Object.assign(new Error("retry"), {
      stdout: JSON.stringify({
        status,
        message: status === "403" ? "API rate limit exceeded" : "unavailable",
      }),
    });
    await assert.rejects(
      happenedOn(ask, async () => {
        throw failure;
      })("team/shed", DAY),
      failure,
    );
  }
});

test("unchanged titles count despite other timeline activity", async () => {
  const renames = { totalCount: 11, filteredCount: 0, nodes: [] };
  const closed = [
    { ...issue(1, null), renames },
    { ...pull(2, true), renames },
  ];
  const events = await happenedOn(async () => page(1, { closed }))("robin/shed", DAY);
  assert.deepEqual(
    events.map((e) => e.which),
    ["#1", "#2"],
  );
});

test("missing or mismatched last title changes exclude the item", async () => {
  const changed = { totalCount: 11, filteredCount: 1 };
  const closed = [
    { ...issue(1, null), renames: { ...changed, nodes: [] } },
    {
      ...pull(2, true),
      renames: { ...changed, nodes: [{ actor: owner, currentTitle: "Earlier" }] },
    },
  ];
  assert.deepEqual(await happenedOn(async () => page(1, { closed }))("robin/shed", DAY), []);
});

const actions = { __typename: "User", login: "github-actions[bot]" };
const queue = { __typename: "Bot", login: "queue" };
const memberPull = {
  ...pull(2, true),
  author: { __typename: "User", login: "helper" },
  authorAssociation: "MEMBER",
  mergedBy: queue,
};
const published = { ...release("v1", at("12")), author: actions };

test("bot releases count by type or login suffix", async (t) => {
  const releases = [published, { ...release("v2", at("13")), author: queue }];
  const events = await happenedOn(
    async () => page(1, { releases }),
    async () => false,
    await settings(t, actions.login, queue.login),
  )("robin/shed", DAY);
  assert.deepEqual(
    events.map((e) => e.which),
    ["v1", "v2"],
  );
});

test("bot merges count for a member's pull request", async (t) => {
  const events = await happenedOn(
    async () => page(1, { closed: [memberPull] }),
    async () => false,
    await settings(t, queue.login),
  )("robin/shed", DAY);
  assert.deepEqual(
    events.map((e) => [e.which, e.became]),
    [["#2", "merged"]],
  );
});

test("a day of owner, member and bot activity needs no REST calls", async (t) => {
  const closed = [issue(1, null), memberPull];
  const events = await happenedOn(
    async () => page(1, { closed, releases: [published] }),
    async (path) => assert.fail(path),
    await settings(t, actions.login, queue.login),
  )("robin/shed", DAY);
  assert.deepEqual(
    events.map((e) => e.which),
    ["#1", "#2", "v1"],
  );
});

test("organization members acting on others' work and publishing releases need no REST", async (t) => {
  const member = (login: string) => ({
    __typename: "User",
    login,
    organization: { login: "team" },
  });
  const item = { ...issue(3, null), author: memberPull.author, authorAssociation: "MEMBER" };
  const answer = page(1, {
    closed: [
      { ...memberPull, mergedBy: member("merger") },
      {
        ...pull(4, true),
        closedAt: at("09"),
        author: queue,
        authorAssociation: "NONE",
        mergedBy: member("maintainer"),
      },
      {
        ...item,
        renames: {
          filteredCount: 1,
          nodes: [{ actor: member("editor"), currentTitle: item.title }],
        },
        closures: { nodes: [{ actor: member("closer") }] },
      },
    ],
    reopened: [
      {
        ...item,
        number: 5,
        timelineItems: { nodes: [{ createdAt: at("13"), actor: member("opener") }] },
      },
    ],
    releases: [{ ...published, author: member("publisher") }],
  });
  answer.data.repository.owner = { __typename: "Organization", login: "team" };
  const events = await happenedOn(
    async () => answer,
    async (path) => assert.fail(path),
    await settings(t, queue.login),
  )("team/shed", DAY);
  assert.deepEqual(
    events.map((e) => e.which),
    ["#4", "#3", "#2", "v1", "#5"],
  );
});

test("membership in another organization cannot establish release authorship for this team", async () => {
  const author = { __typename: "User", login: "guest", organization: { login: "elsewhere" } };
  const answer = page(1, { releases: [{ ...published, author }] });
  answer.data.repository.owner = { __typename: "Organization", login: "team" };
  assert.deepEqual(
    await happenedOn(
      async () => answer,
      async () => false,
    )("team/shed", DAY),
    [],
  );
});

test("bot logins match with or without the GitHub suffix", async (t) => {
  const bot = { __typename: "Bot", login: "dependabot" };
  const closed = [{ ...pull(2, true), author: bot, mergedBy: bot }];
  const read = happenedOn(
    async () => page(1, { closed, releases: [published] }),
    async (path) => assert.fail(path),
    await settings(t, "dependabot[bot]", "github-actions"),
  );
  const events = await read("robin/shed", DAY);
  assert.deepEqual(
    events.map(({ which, became, title }) => [which, became, title]),
    [
      ["#2", "merged", "Pull 2"],
      ["v1", "released", ""],
    ],
  );
});

test("only configured bots can close, merge, reopen or publish", async (t) => {
  const folder = await settings(t);
  const closed = [
    { ...issue(1, null), author: queue, closures: { nodes: [{ actor: queue }] } },
    { ...pull(2, true), author: actions, mergedBy: actions },
    { ...issue(3, null), author: actions },
  ];
  const reopened = [
    { ...issue(4, null), timelineItems: { nodes: [{ createdAt: at("13"), actor: actions }] } },
  ];
  const ask = async () => page(1, { closed, reopened, releases: [published] });
  const read = happenedOn(ask, async (path) => assert.fail(path), folder);
  const events = async () =>
    (await read("robin/shed", DAY)).map(({ which, became, title }) => [which, became, title]);
  assert.deepEqual(await events(), []);
  const file = join(folder, "github-bots.txt");
  await writeFile(file, "QUEUE\n# github-actions[bot]\n");
  const closure = ["#1", "completed", "Issue 1"];
  assert.deepEqual(await events(), [closure]);
  await writeFile(file, "queue\ngithub-actions[bot]\n");
  assert.deepEqual(await events(), [
    closure,
    ["#3", "completed", "Issue 3"],
    ["#2", "merged", "Pull 2"],
    ["v1", "released", ""],
    ["#4", "reopened", "Issue 4"],
  ]);
  await writeFile(file, "");
  assert.deepEqual(await events(), []);
});

test("copied titles stay out even when the bot's action counts", async (t) => {
  const guest = { __typename: "User", login: "guest" };
  const copied = "An outsider's words";
  const renames = { filteredCount: 1, nodes: [{ actor: queue, currentTitle: copied }] };
  const closed = [
    {
      ...issue(1, null),
      author: guest,
      authorAssociation: "NONE",
      title: copied,
      renames,
      closures: { nodes: [{ actor: queue }] },
    },
    { ...pull(5, true), author: actions, title: copied, mergedBy: queue },
    {
      ...pull(3, true),
      title: copied,
      renames: { filteredCount: 1, nodes: [{ actor: guest, currentTitle: copied }] },
      mergedBy: queue,
    },
    { ...memberPull, number: 4, repository: { id: "another" } },
    memberPull,
  ];
  const folder = await settings(t);
  const read = happenedOn(
    async () => page(1, { closed }),
    async () => false,
    folder,
  );
  assert.deepEqual(await read("robin/shed", DAY), []);
  await writeFile(join(folder, "github-bots.txt"), queue.login);
  const merged = {
    what: "pull request",
    became: "merged",
    into: { branch: "main", isDefault: true },
    at: new Date(at("11")).toISOString(),
  };
  assert.deepEqual(await read("robin/shed", DAY), [
    {
      what: "issue",
      which: "#1",
      title: "",
      became: "completed",
      at: new Date(at("10")).toISOString(),
    },
    { ...merged, which: "#5", title: "" },
    { ...merged, which: "#3", title: "" },
    { ...merged, which: "#2", title: "Pull 2" },
  ]);
});
