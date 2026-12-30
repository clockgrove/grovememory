/**
 * What GitHub is asked, through `gh` with the person's own sign-in: what a repository is called now,
 * and what was merged, closed and released in it on a day. Only reading, and nothing of the record is
 * sent.
 */
import { botLogin, githubBots } from "./open.ts";
import { byTime } from "./order.ts";
import { dayOf, nextDay } from "./retry.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { SetupError } from "./failure.ts";
import type { DayOnGitHub } from "./items.ts";

const run = promisify(execFile);

/** A repository on GitHub. */
export interface Repository {
  /** `owner/name`, as it is called now. */
  address: string;
  /** Its number, which it keeps when it is renamed or gets another owner. */
  id: string;
}

/** What GitHub says now of a repository. */
export interface Answered extends Repository {
  /** Whether this login can push to it. */
  push: boolean;
}

/**
 * The repository at `owner/name`, as its host has it now. Undefined when the host answers that there
 * is none, or none that this login may see. A failure throws so the reader can try again.
 */
export type NowCalled = (address: string) => Promise<Answered | undefined>;

/**
 * Whether a failed `gh api` call was GitHub's answer that there is no such repository, or none that
 * this login may see. `gh` then prints the answer, which holds its status. Anything else is no answer
 * about the repository: a rate limit, no login, no connection or no `gh`.
 */
export function isNoSuchRepository(failure: unknown): boolean {
  try {
    return JSON.parse(String((failure as { stdout?: unknown })?.stdout)).status === "404";
  } catch {
    return false; // nothing came back from GitHub
  }
}

/** Asks once about each repository in a run, also when the answer has another name for it. */
export function askOnce(ask: NowCalled): NowCalled {
  const answers = new Map<string, ReturnType<NowCalled>>();
  return async (address) => {
    const known = answers.get(address.toLowerCase()) ?? ask(address);
    answers.set(address.toLowerCase(), known);
    const found = await known;
    if (found) answers.set(found.address.toLowerCase(), known);
    return found;
  };
}

/**
 * For a program that keeps running. After a failure a repository is asked about again only once as much
 * time has passed since the last try as it had been failing by then: at 0, 5, 10, 20 and 40 minutes and
 * so on, for rounds of 5 minutes, and from the start on a new day (UTC). Until then it fails as before.
 */
export function askLess(ask: NowCalled, now: () => Date): NowCalled {
  const failing = new Map<string, { since: number; next: number; error: unknown }>();
  return async (address) => {
    const at = now();
    const before = failing.get(address);
    if (before && at.getTime() < before.next) throw before.error;
    try {
      const found = await ask(address);
      failing.delete(address);
      return found;
    } catch (error) {
      const isToday = before && before.since >= Date.parse(dayOf(at));
      const since = isToday ? before.since : at.getTime();
      const next = Math.min(2 * at.getTime() - since, nextDay(at));
      failing.set(address, { since, next, error });
      throw error;
    }
  };
}

/** GitHub answers for a former address of a repository with what it is called now. */
export const askGitHub: NowCalled = async (address) => {
  try {
    const fields = "[.full_name, .id, .permissions.push] | @tsv";
    const { stdout } = await run("gh", ["api", `repos/${address}`, "--jq", fields], {
      // It takes a second when nothing else runs. A scan gives up after two of these.
      timeout: 10_000,
    });
    const [now, id, push] = stdout.trim().split("\t");
    return now && id ? { address: now, id, push: push === "true" } : undefined;
  } catch (cause) {
    if (isNoSuchRepository(cause)) return undefined;
    throw new SetupError(
      "GitHub did not say what a repository is called now and who can push to it. Until it does, the logged name is used, and what happens there is read for a day at most after its last answer. Its hourly limit may be used up, `gh` may not be logged in, or there is no connection. Check with `gh api rate_limit` and run again.",
      { cause },
    );
  }
};

/** What was merged, closed or released on a UTC day in the repository at `owner/name`. It throws without an answer. */
export type HappenedOn = (address: string, day: string) => Promise<DayOnGitHub["events"]>;

const actorFields = `{ __typename login ... on User { organization(login: $owner) { login } } }`;
const origin = `
  authorAssociation author ${actorFields}
  repository { id }
  renames: timelineItems(itemTypes: [RENAMED_TITLE_EVENT], last: 1) {
    filteredCount
    nodes { ... on RenamedTitleEvent { actor ${actorFields} currentTitle } }
  }`;
const closure = `closures: timelineItems(itemTypes: [CLOSED_EVENT], last: 1) {
  nodes { ... on ClosedEvent { actor ${actorFields} } }
}`;

/** The most recent title change and action are independent, even across reopenings. */
const QUERY = `query($owner: String!, $name: String!, $closed: String!, $open: String!, $after: String, $older: String) {
  search(type: ISSUE, query: $closed, first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on Issue { number title closedAt stateReason ${origin} ${closure} }
      ... on PullRequest { number title closedAt merged baseRefName mergedBy ${actorFields} ${origin} ${closure} }
    }
  }
  reopened: search(type: ISSUE, query: $open, first: 100) {
    nodes {
      ... on Issue {
        number
        title
        ${origin}
        timelineItems(itemTypes: [REOPENED_EVENT], last: 1) {
          nodes { ... on ReopenedEvent { createdAt actor ${actorFields} } }
        }
      }
    }
  }
  repository(owner: $owner, name: $name) {
    id owner { __typename login }
    defaultBranchRef { name }
    releases(first: 100, after: $older, orderBy: { field: CREATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { tagName name createdAt publishedAt isPrerelease author ${actorFields} }
    }
  }
}`;
const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const Actor = z
  .object({
    __typename: z.string(),
    login: z.string().min(1),
    organization: z.object({ login: z.string() }).nullish(),
  })
  .nullish();
type Actor = z.infer<typeof Actor>;
const Origin = z.object({
  repository: z.object({ id: z.string() }),
  authorAssociation: z.string().nullish(),
  author: Actor,
  renames: z
    .object({
      filteredCount: z.int().nonnegative(),
      nodes: z.array(z.object({ actor: Actor, currentTitle: z.string() }).nullable()),
    })
    .nullish(),
  title: z.string(),
  number: z.int(),
});
const Answer = z.object({
  data: z.object({
    search: z.object({
      pageInfo,
      nodes: z.array(
        z.object({
          __typename: z.enum(["Issue", "PullRequest"]),
          ...Origin.shape,
          closedAt: z.string().nullable(),
          mergedBy: Actor,
          closures: z.object({ nodes: z.array(z.object({ actor: Actor }).nullable()) }).nullish(),
          ...{ stateReason: z.string().nullish(), merged: z.boolean().optional() },
          baseRefName: z.string().optional(),
        }),
      ),
    }),
    reopened: z.object({
      nodes: z.array(
        z.object({
          ...Origin.shape,
          timelineItems: z.object({
            nodes: z.array(z.object({ createdAt: z.string(), actor: Actor }).nullable()),
          }),
        }),
      ),
    }),
    repository: z.object({
      id: z.string(),
      owner: Actor,
      defaultBranchRef: z.object({ name: z.string() }).nullable(),
      releases: z.object({
        pageInfo,
        nodes: z.array(
          z.object({
            author: Actor,
            ...{ tagName: z.string(), name: z.string().nullable(), createdAt: z.string() },
            ...{ publishedAt: z.string().nullable(), isPrerelease: z.boolean() },
          }),
        ),
      }),
    }),
  }),
});

const askGraphQL = async (variables: Record<string, string>): Promise<unknown> => {
  const fields = Object.entries({ query: QUERY, ...variables });
  const args = fields.flatMap(([name, value]) => ["-f", `${name}=${value}`]);
  return JSON.parse((await run("gh", ["api", "graphql", ...args])).stdout);
};

async function get(path: string): Promise<unknown> {
  const { stdout } = await run("gh", ["api", path]);
  return stdout ? JSON.parse(stdout) : true;
}

/** A permission denial proves nothing about this actor. Limits and outages retry the day. */
function attribution(request: typeof get): typeof get {
  return async (path) => {
    try {
      return await request(path);
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      const answer = [stdout, stderr].join(" ");
      if (isNoSuchRepository(error) || /\(HTTP 404\)/.test(answer)) return false;
      if (
        /(?:"status"\s*:\s*"?403|\(HTTP 403\))/.test(answer) &&
        !/rate limit|abuse detection/i.test(answer)
      )
        return false;
      throw error;
    }
  };
}

type Repo = z.infer<typeof Answer>["data"]["repository"];
function isBot(actor: NonNullable<Actor>) {
  return actor.__typename === "Bot" || actor.login.endsWith("[bot]");
}

function trust(address: string, repo: Repo, request: typeof get, bots: ReadonlySet<string>) {
  const read = attribution(request);
  const known = new Map<string, boolean>();
  const trusted = async (actor: Actor, association?: string | null): Promise<boolean> => {
    if (!actor) return false;
    const { login, __typename } = actor;
    if (isBot(actor)) return bots.has(botLogin(login));
    if (__typename !== "User") return false;
    if (
      login === repo.owner?.login ||
      (repo.owner?.__typename === "Organization" &&
        actor.organization?.login === repo.owner.login) ||
      ["OWNER", "MEMBER", "COLLABORATOR"].includes(association ?? "")
    )
      return true;
    if (!known.has(login)) {
      const user = encodeURIComponent(login);
      const allowed =
        (await read(`repos/${address}/collaborators/${user}`)) === true ||
        (repo.owner?.__typename === "Organization" &&
          (await read(`orgs/${repo.owner.login}/members/${user}`)) === true);
      known.set(login, allowed);
    }
    return known.get(login) === true;
  };
  // An empty title keeps a named bot's action. Undefined rejects the event altogether.
  const titleFor = async (
    { repository, author, authorAssociation, renames, title }: z.infer<typeof Origin>,
    action: Actor,
  ) => {
    if (repository.id !== repo.id || !action) return undefined;
    const bot = isBot(action);
    if (bot && !(await trusted(action))) return undefined;
    const withheld = bot ? "" : undefined;
    if (!renames || !(await trusted(author, authorAssociation))) return withheld;
    const by = async (actor: Actor) =>
      (actor && actor.login === author?.login && actor.__typename === author.__typename) ||
      (await trusted(actor));
    const last = renames.nodes[0];
    if (
      renames.filteredCount === 0
        ? renames.nodes.length !== 0
        : !last || last.currentTitle !== title || !(await by(last.actor))
    )
      return withheld;
    return bot || (await by(action)) ? title : undefined;
  };
  return { trusted, titleFor };
}

/** `ask` sends the variables of `QUERY`. */
export const happenedOn =
  (ask = askGraphQL, read = get, settings?: string): HappenedOn =>
  async (address, day) => {
    const [owner = "", name = ""] = address.split("/");
    const closed = `repo:${address} closed:${day}T00:00:00Z..${day}T23:59:59Z`;
    const open = `repo:${address} is:issue is:open updated:>=${day}T00:00:00Z sort:updated-asc`;
    const events: DayOnGitHub["events"] = [];
    const cursors: { after?: string; older?: string } = {};
    let checks: ReturnType<typeof trust> | undefined;
    for (;;) {
      const answer = Answer.parse(await ask({ owner, name, closed, open, ...cursors }));
      const { search, reopened, repository } = answer.data;
      checks ??= trust(address, repository, read, await githubBots(settings));
      const main = repository.defaultBranchRef?.name;
      // Every page has the same open ones.
      const again = cursors.after || cursors.older ? [] : reopened.nodes;
      for (const node of again) {
        const { number, timelineItems } = node;
        const action = timelineItems.nodes[0];
        const at = timeOn(day, action?.createdAt ?? null);
        if (!at) continue;
        const title = await checks.titleFor(node, action?.actor);
        if (title !== undefined)
          events.push({ what: "issue", which: `#${number}`, title, became: "reopened", at });
      }
      for (const node of search.nodes) {
        const { __typename, number, closedAt, stateReason, merged, baseRefName } = node;
        const at = timeOn(day, closedAt);
        if (!at) continue; // opened again since
        const issue = __typename === "Issue";
        const action = merged ? node.mergedBy : node.closures?.nodes[0]?.actor;
        const title = await checks.titleFor(node, action);
        if (title === undefined) continue;
        const reason = issue ? (stateReason ?? "COMPLETED") : merged ? "merged" : "not merged";
        events.push({
          ...{ what: issue ? "issue" : "pull request", which: `#${number}`, title, at },
          became: reason.toLowerCase().replaceAll("_", " "),
          ...(merged &&
            baseRefName && {
              into: { branch: baseRefName, isDefault: baseRefName === main },
            }),
        });
      }
      const { releases } = repository;
      for (const { tagName, name, publishedAt, isPrerelease, author } of releases.nodes) {
        const at = timeOn(day, publishedAt);
        const became = isPrerelease ? "pre-released" : "released";
        // GitHub restricts editing and publishing releases to writers, including for drafts.
        if (at && (await checks.trusted(author)))
          events.push({ what: "release", which: tagName, title: name ?? "", became, at });
      }
      const moreReleases =
        releases.pageInfo.hasNextPage && (releases.nodes.at(-1)?.createdAt ?? "") >= day;
      if (!search.pageInfo.hasNextPage && !moreReleases) return events.sort(byTime);
      // A list that is done gives an empty page after its last, and one with nothing has no cursor.
      const [after, older] = [search.pageInfo.endCursor, releases.pageInfo.endCursor];
      Object.assign(cursors, { ...(after && { after }), ...(older && { older }) });
    }
  };

const timeOn = (day: string, time: string | null) =>
  time?.startsWith(day) ? new Date(time).toISOString() : undefined;
