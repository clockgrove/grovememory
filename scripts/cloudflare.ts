/**
 * The owner's Cloudflare account, for the commands here: `openAccount` checks the token,
 * and `runWrangler` runs Wrangler with it. Neither prints the token.
 */
import { writeWhole } from "../src/whole-file.ts";
import "../src/network.ts";
import { type ChildProcess, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import Cloudflare, { APIError, NotFoundError, PermissionDeniedError } from "cloudflare";
import { SetupError } from "../src/failure.ts";

/** The names of the Worker and its buckets, as in `wrangler.jsonc`. */
export const WORKER = "grovememory";
export const BUCKET = "grovememory";
export const INDEX_BUCKET = "grovememory-index";
/** What Wrangler names the Container of the index's server. */
export const CONTAINER = "grovememory-groveindexserver";

/** What the token must be allowed: the name in Cloudflare's API, and the one in its dashboard. */
const NEEDED = {
  "Workers Scripts Write": "Workers Scripts: Edit",
  "Workers R2 Storage Write": "Workers R2 Storage: Edit",
  "Workers Containers Write": "Workers Containers: Edit",
  "Access: Apps and Policies Write": "Access: Apps and Policies: Edit",
  "Access: Organizations, Identity Providers, and Groups Write":
    "Access: Organizations, Identity Providers, and Groups: Edit",
};
/** Without it the token can't tell what it is allowed. */
const TO_TELL = "API Tokens: Read";

export interface Account {
  cf: Cloudflare;
  /** Goes with every call. */
  in: { account_id: string };
}

/** The account that the token is for. */
export async function signIn(env: NodeJS.ProcessEnv): Promise<Account> {
  const apiToken = env.CLOUDFLARE_API_TOKEN;
  if (!apiToken) throw new SetupError("Set CLOUDFLARE_API_TOKEN for grovememory deploy.");
  // Another sign-in that the environment has must not be used beside it.
  const alone = { apiKey: null, apiEmail: null, userServiceKey: null };
  const cf = new Cloudflare({ apiToken, ...alone, baseURL: env.CLOUDFLARE_BASE_URL });

  let account_id = env.CLOUDFLARE_ACCOUNT_ID ?? "";
  if (!account_id) {
    // One page: Cloudflare gives the same accounts again for each further one.
    const accounts = await cf.accounts.list().then(({ result }) => result, orNone([]));
    if (accounts.length !== 1)
      throw new SetupError(
        "Set CLOUDFLARE_ACCOUNT_ID: the token doesn't say which one account it is for. It is in the dashboard's address, after dash.cloudflare.com/.",
      );
    account_id = accounts[0]?.id ?? "";
  }
  return { cf, in: { account_id } };
}

/** Says what is missing before anything is looked at or changed. */
export async function openAccount(env: NodeJS.ProcessEnv): Promise<Account> {
  const { cf, in: account } = await signIn(env);
  const token = await cf.accounts.tokens.verify(account).catch(orNone(undefined));
  if (token?.status !== "active")
    throw new SetupError("CLOUDFLARE_API_TOKEN is not an active API token of this account.");
  const details = await cf.accounts.tokens.get(token.id, account).catch(orNone(undefined));
  if (!details)
    throw new SetupError(
      `The token lacks the permission "${TO_TELL}", so it can't say whether it has the others: ${Object.values(NEEDED).join("; ")}.`,
    );
  const allowed = new Set(
    (details.policies ?? [])
      .filter(({ effect }) => effect === "allow")
      .flatMap((policy) => policy.permission_groups.map(({ name }) => name)),
  );
  const lacking = Object.entries(NEEDED).filter(([name]) => !allowed.has(name));
  if (lacking.length)
    throw new SetupError(`The token lacks: ${lacking.map(([, shown]) => shown).join("; ")}.`);
  return { cf, in: account };
}

/** Takes a refusal or a thing that isn't there for `none`. Any other error is thrown on. */
export const orNone =
  <T>(none: T) =>
  (error: unknown): T => {
    if (error instanceof APIError && error.status && error.status < 500 && error.status !== 429)
      return none;
    throw error;
  };

/** Takes a thing that isn't there for undefined, and nothing else. */
export function orMissing(error: unknown): undefined {
  if (!(error instanceof NotFoundError)) throw error;
}

export const isRefused = (error: unknown) => error instanceof PermissionDeniedError;

/** Why it failed, in Cloudflare's own words where it gave some. */
export function reasonOf(error: unknown): string {
  if (error instanceof APIError && error.errors.length)
    return error.errors.map(({ code, message }) => `${message} (${code})`).join("; ");
  return error instanceof Error ? error.message : "unknown error";
}

export function settingsFolder(env: NodeJS.ProcessEnv): string {
  const folder = env.GROVEMEMORY_CONFIG_DIR;
  if (!folder || !isAbsolute(folder))
    throw new SetupError("Set GROVEMEMORY_CONFIG_DIR to the full path of the settings' folder.");
  return folder;
}

/** Runs a command, and says in a line why it failed. */
export async function main(command: () => Promise<void>): Promise<void> {
  try {
    await command();
  } catch (error) {
    console.error(reasonOf(error));
    console.error("Run it again once that is put right: it goes on from there.");
    process.exitCode = 1;
  }
}

/**
 * All of a list, to the first page that brings nothing new: Cloudflare can give the same things again
 * for each further page, and then never an empty one.
 */
export async function all<T extends { id?: string }>(
  list: Promise<{ iterPages(): AsyncIterable<{ getPaginatedItems(): T[] }> }>,
): Promise<T[]> {
  const found = new Map<string | undefined, T>();
  for await (const page of (await list).iterPages()) {
    const before = found.size;
    for (const one of page.getPaginatedItems()) found.set(one.id, one);
    if (found.size === before) break;
  }
  return [...found.values()];
}

/** The Container of the index's server, once it is made. */
export async function findContainer({ cf, in: account }: Account) {
  const applications = await all(cf.containers.applications.list(account));
  return applications.find(({ name }) => name === CONTAINER);
}

/**
 * Calls `clean` when this command is interrupted, which then ends as it would have. What was asked for
 * last is done first. Gives what is to be called once that is not needed any more.
 */
function whenInterrupted(clean: () => void): () => void {
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const end = (signal: NodeJS.Signals) => {
    over();
    clean();
    process.kill(process.pid, signal);
  };
  const over = () => {
    for (const signal of signals) process.off(signal, end);
  };
  for (const signal of signals) process.prependListener(signal, end);
  return over;
}

/** Waits for a command, and gives what it ended with. It is stopped when this one is interrupted. */
export async function ended(command: ChildProcess): Promise<number | null> {
  const over = whenInterrupted(() => command.kill());
  try {
    return await new Promise((resolve, reject) => {
      command.once("error", reject).once("close", resolve);
    });
  } finally {
    over();
  }
}

/** Does the work with a folder that is gone afterwards, also when this command is interrupted. */
export async function inTemporary<T>(work: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "grovememory-"));
  const over = whenInterrupted(() => rmSync(folder, { recursive: true, force: true }));
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true });
    over();
  }
}

/** Runs one Wrangler command, and gives what it answers. Throws with what it said when it fails. */
export type Wrangler = (args: string[]) => Promise<string>;

export const ROOT = join(import.meta.dirname, "..");

/**
 * Its home is an empty folder: with a sign-in of `wrangler login` on the computer it looks at what that
 * one may do, though it has the token.
 */
export const runWrangler =
  (env: NodeJS.ProcessEnv, account?: Account): Wrangler =>
  (args) =>
    inTemporary(async (home) => {
      const manifest = new URL(import.meta.resolve("wrangler/package.json"));
      const bin = fileURLToPath(new URL("bin/wrangler.js", manifest).href);
      // Wrangler creates .wrangler beside its config. The installation can be read-only.
      const config: string[] = [];
      if (!args.includes("--config")) {
        const file = join(home, "wrangler.json");
        const settings = JSON.parse(await readFile(join(ROOT, "wrangler.jsonc"), "utf8"));
        settings.main = join(ROOT, settings.main);
        const server = settings.containers[0].images.server;
        server.dockerfile = join(ROOT, server.dockerfile);
        await writeWhole(file, JSON.stringify(settings), { mode: 0o666 });
        config.push("--config", file);
      }
      const wrangler = spawn(process.execPath, [bin, ...args, ...config], {
        cwd: home,
        env: {
          ...{ ...env, HOME: home, XDG_CONFIG_HOME: home },
          ...{ CLOUDFLARE_ACCOUNT_ID: account?.in.account_id, CI: "true" },
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let [said, answer] = ["", ""];
      for (const stream of [wrangler.stdout, wrangler.stderr])
        stream.setEncoding("utf8").on("data", (text: string) => {
          said += text;
          if (stream === wrangler.stdout) answer += text;
        });
      if ((await ended(wrangler)) !== 0) {
        const token = env.CLOUDFLARE_API_TOKEN;
        const message = token ? said.replaceAll(token, "<token>") : said;
        throw new SetupError(`Wrangler failed:\n${message.trim()}`);
      }
      return answer;
    });
