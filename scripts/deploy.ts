/**
 * Sets the server up in the owner's Cloudflare account, and checks it from outside:
 *
 *     grovememory deploy --owner <email address> [--dry-run] [--subdomain <name>] [--new-keys]
 *
 * It takes CLOUDFLARE_API_TOKEN, and GROVEMEMORY_CONFIG_DIR for the keys' files. Each part is looked
 * at first, and only what is missing or wrong is made or changed. So run it again after a stop, or
 * for a new version of the code.
 *
 * The page is never open to anyone else, in any order of the parts: the Worker refuses everyone until
 * it has all the settings of the sign-in, and it goes up with the hashes of the keys in one step.
 */
import { writeWhole } from "../src/whole-file.ts";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createKey } from "@clockgrove/groveindex";
import type {
  ApplicationCreateParams,
  ApplicationListResponse,
} from "cloudflare/resources/zero-trust/access/applications";
import type { BucketCreateParams } from "cloudflare/resources/r2/buckets";
import { z } from "zod";
import { SetupError } from "../src/failure.ts";
import { FIELDS } from "../src/hits.ts";
import { type Entry, entryFor } from "../src/keys.ts";
import { readSecret } from "../src/models.ts";
import { quote, toolCommand } from "../src/session-help.ts";
import type { SignInSettings } from "../src/sign-in.ts";
import { type Check, checkServer } from "./check-server.ts";
import {
  type Account,
  all,
  BUCKET,
  findContainer,
  INDEX_BUCKET,
  inTemporary,
  isRefused,
  main,
  openAccount,
  orMissing,
  orNone,
  ROOT,
  reasonOf,
  runWrangler,
  settingsFolder,
  WORKER,
  type Wrangler,
} from "./cloudflare.ts";
import { accountImage } from "./image.ts";

/** The keys that this computer needs, by the file in the settings' folder that each is read from. */
export const KEYS = { "server-key": "write", "session-key": "read" } as const;
type KeyFile = keyof typeof KEYS;
/** The Worker's own key for the index's server. Nothing else has it, so a new one shuts nobody out. */
const INDEX_KEY = "index-key";
/** The API token that the index's server reads and writes its bucket with. The owner makes it. */
const INDEX_TOKEN = "index-token";
/** Every file that is only of use with this server. */
export const FILES = [...Object.keys(KEYS), INDEX_KEY, INDEX_TOKEN, "server"];

/** Cloudflare's sizes of a Container, and its prices for a second: https://developers.cloudflare.com/containers/platform/pricing/ */
const SIZES: Record<string, { vcpu: number; memoryGiB: number; diskGB: number }> = {
  "standard-2": { vcpu: 1, memoryGiB: 6, diskGB: 12 },
  "standard-3": { vcpu: 2, memoryGiB: 8, diskGB: 16 },
  "standard-4": { vcpu: 4, memoryGiB: 12, diskGB: 20 },
};
const PRICES = { vcpu: 0.00002, memoryGiB: 0.0000025, diskGB: 0.00000007 };
const [HOUR, MONTH] = [3600, 730 * 3600];

/** What the index's server costs. It runs all the time, and what the plan includes is left out. */
export function costsOf(size: string): string {
  const has = SIZES[size];
  if (!has)
    throw new SetupError(
      `SERVER_SIZE in wrangler.jsonc is ${size}. Set it to ${Object.keys(SIZES).join(", ")}: the image needs that much.`,
    );
  const always = (has.memoryGiB * PRICES.memoryGiB + has.diskGB * PRICES.diskGB) * MONTH;
  const hour = has.vcpu * PRICES.vcpu * HOUR;
  const most = has.vcpu * PRICES.vcpu * MONTH;
  return `$${always.toFixed(0)} per month for its memory and disk, as it always runs, and $${hour.toFixed(3)} for each hour that its processor is all in use, so $${most.toFixed(0)} at most`;
}

/** What the Worker checks by a key itself, so that Access lets it through. */
export const PUBLIC_PATHS = ["/mcp", "/v1/*", "/healthz"];
const OVERRIDES = PUBLIC_PATHS.map(
  (path_pattern) => ({ path_pattern, behavior: "public" }) as const,
);
/**
 * The browser sends the sign-in's cookie from another site only when a link there is opened. With
 * `strict` signing in could go round in circles:
 * https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/
 */
const SAME_SITE = "lax";
/** The sign-in page shows it to anyone. */
const SHOWN_NAME = "Page";

export interface Options {
  account: Account;
  wrangler: Wrangler;
  /** The settings' folder. */
  folder: string;
  owner: string;
  dryRun?: boolean;
  subdomain?: string;
  newKeys?: boolean;
  say?: (line: string) => void;
  check?: Check;
  image?: Awaited<ReturnType<typeof accountImage>>;
}

type State = "is right" | "make" | "change";
interface Part {
  name: string;
  /** What it costs a month, where it can cost something. */
  costs?: string;
  inspect: () => Promise<State>;
  act: () => Promise<unknown>;
}

export async function deployServer({
  account: { cf, in: account },
  image: given,
  wrangler,
  folder,
  owner,
  dryRun = false,
  subdomain,
  newKeys = false,
  say = console.log,
  check = checkServer,
}: Options): Promise<void> {
  const { access, organizations, identityProviders } = cf.zeroTrust;
  const image = given ?? (await accountImage({ cf, in: account }));
  // What one part finds or makes and a later one needs.
  let host = "";
  let team: string | undefined;
  let pin: string | undefined;
  let app: ApplicationListResponse.SelfHostedApplication | undefined;
  let keys: Partial<Record<KeyFile, string>> = {};
  let indexKey: string | undefined;
  let bucketKey: { id: string; secret: string } | undefined;
  const areas: Record<string, string | undefined> = {};

  const settingsOf = async () => {
    const worker = await cf.workers.scripts.scriptAndVersionSettings
      .get(WORKER, account)
      .catch(orMissing);
    return worker && { tag: worker.annotations?.["workers/tag"], bindings: worker.bindings ?? [] };
  };
  const bundled = await bundle(wrangler);
  const size = String(bundled.settings.SERVER_SIZE);
  const sameArea = () => {
    const [of, its] = [areas[BUCKET], areas[INDEX_BUCKET]];
    if (of !== its)
      throw new SetupError(
        `The bucket ${BUCKET} is in ${of}, and ${INDEX_BUCKET} in ${its}. Both and the index's server belong in one area. ${INDEX_BUCKET} has only a copy, so delete it and run this again.`,
      );
  };
  const wanted = () => {
    const entries = Object.entries(KEYS).flatMap(([file, scope]): Entry[] => {
      const key = keys[file as KeyFile];
      return key ? [entryFor(key, scope, file)] : [];
    });
    const signIn: SignInSettings = {
      GROVEMEMORY_OWNER_EMAIL: owner,
      ...(team && { GROVEMEMORY_ACCESS_TEAM: team }),
      ...(app?.aud && { GROVEMEMORY_ACCESS_AUD: app.aud }),
    };
    const indexEntry = indexKey && entryFor(indexKey, "write", INDEX_KEY);
    const secrets = {
      GROVEMEMORY_KEYS: JSON.stringify(entries),
      ...signIn,
      GROVEINDEX_API_KEY: indexKey ?? "",
      GROVEINDEX_CONFIG_JSON: JSON.stringify({ keys: [indexEntry], fields: FIELDS }),
      AWS_ACCESS_KEY_ID: bucketKey?.id ?? "",
      AWS_SECRET_ACCESS_KEY: bucketKey?.secret ?? "",
    };
    // The server is asked for where its bucket is, as each save goes there before it is answered.
    const settings = JSON.stringify({
      ...bundled.settings,
      SERVER_LOCATION: areas[INDEX_BUCKET],
      GROVEINDEX_COPY_ENDPOINT: `https://${account.account_id}.r2.cloudflarestorage.com`,
    });
    // The version that runs is named after all that it is made of. So another one shows as wrong.
    const made = [bundled.code, JSON.stringify(secrets), settings];
    const tag = made.reduce((hash, part) => hash.update(part), createHash("sha256")).digest("hex");
    return { secrets, settings, tag };
  };
  let isDeployed = false;
  const deploy = async () => {
    isDeployed = true;
    const { secrets, settings, tag } = wanted();
    await inTemporary(async (temporary) => {
      const file = join(temporary, "secrets.json");
      await writeWhole(file, JSON.stringify(secrets));
      // The Worker's settings, with the account's copy of the image in place of the published one.
      const config = JSON.parse(await readFile(join(ROOT, "wrangler.jsonc"), "utf8"));
      config.main = join(ROOT, config.main);
      config.containers[0].images = { server: { image: image.reference } };
      const configFile = join(temporary, "wrangler.json");
      await writeWhole(configFile, JSON.stringify(config), { mode: 0o666 });
      const now = ["--durable-objects-code-update-mode", "immediate", "--config", configFile];
      const vars = ["--var", `GROVEINDEX_SETTINGS:${settings}`];
      await wrangler(["deploy", "--secrets-file", file, "--tag", tag, ...vars, ...now]);
    });
  };
  const findApp = async () => {
    const apps = await all(access.applications.list(account));
    return apps.filter(isSelfHosted).find(({ destinations }) => ours(destinations, host));
  };

  const parts: Part[] = [
    {
      name: "The account's address under workers.dev",
      inspect: async () => {
        const has = await cf.workers.subdomains.get(account).catch(orNone(undefined));
        const name = has?.subdomain || subdomain;
        if (!name)
          throw new SetupError(
            "The account has no address under workers.dev yet. Choose its name with --subdomain <name>: it is for all Workers of the account, and stays.",
          );
        host = hostOf(name);
        return has?.subdomain ? "is right" : "make";
      },
      act: () => cf.workers.subdomains.update({ ...account, subdomain: subdomain ?? "" }),
    },
    {
      name: `The bucket ${BUCKET}`,
      costs: "nothing up to 10 GB, then $0.0185 for each GB",
      inspect: async () => {
        try {
          const bucket = await cf.r2.buckets.get(BUCKET, account).catch(orMissing);
          areas[BUCKET] = areaOf(bucket);
          return bucket ? "is right" : "make";
        } catch (error) {
          if (!isRefused(error)) throw error;
          throw new SetupError(
            "R2 is not turned on in this account. Open https://dash.cloudflare.com/?to=/:account/r2/overview and add it.",
          );
        }
      },
      act: async () => {
        await cf.r2.buckets.create({ ...account, name: BUCKET });
        areas[BUCKET] = areaOf(await cf.r2.buckets.get(BUCKET, account));
      },
    },
    {
      name: `The bucket ${INDEX_BUCKET}, with the search index's copy`,
      costs: "the same, together with the other one",
      inspect: async () => {
        const bucket = await cf.r2.buckets.get(INDEX_BUCKET, account).catch(orMissing);
        areas[INDEX_BUCKET] = areaOf(bucket);
        if (bucket) sameArea();
        return bucket ? "is right" : "make";
      },
      act: async () => {
        const locationHint = areas[BUCKET] as Area;
        await cf.r2.buckets.create({ ...account, name: INDEX_BUCKET, locationHint });
        areas[INDEX_BUCKET] = areaOf(await cf.r2.buckets.get(INDEX_BUCKET, account));
        sameArea();
      },
    },
    {
      name: `The token of the index's server for that bucket, in ${INDEX_TOKEN}, which you make`,
      inspect: async () => {
        const value = await readSecret(folder, INDEX_TOKEN);
        if (!value) return "make";
        bucketKey = await bucketKeyOf({ cf, in: account }, value);
        return "is right";
      },
      act: async () => {
        throw new SetupError(HOW_TO_MAKE_A_TOKEN);
      },
    },
    {
      name: `The keys for this computer, in ${Object.keys(KEYS).join(" and ")}`,
      inspect: async () => {
        const has = await Promise.all(
          Object.keys(KEYS).map(async (file) => [file, await readSecret(folder, file)] as const),
        );
        const missing = has.filter(([, key]) => !key);
        if (missing.length && !newKeys && (await settingsOf()))
          throw new SetupError(
            `The server is there, and ${missing.map(([file]) => file).join(" and ")} is not in the settings' folder. Copy it from the computer that has it, or give --new-keys: then only this computer's keys open the server.`,
          );
        keys = newKeys ? {} : Object.fromEntries(has);
        indexKey = newKeys ? undefined : await readSecret(folder, INDEX_KEY);
        return newKeys ? "change" : missing.length || !indexKey ? "make" : "is right";
      },
      act: async () => {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const make = async (file: string, scope: "read" | "write") => {
          const { secret } = createKey({ scope, label: file });
          await writeWhole(join(folder, file), `${secret}\n`);
          return secret;
        };
        for (const [file, scope] of Object.entries(KEYS))
          keys[file as KeyFile] ??= await make(file, scope);
        indexKey ??= await make(INDEX_KEY, "write");
      },
    },
    {
      name: "The account's copy of the index's image, 0.8 GB to download and to send",
      costs:
        "no price is published. It counts towards the 50 GB of images that an account can have",
      inspect: async () => ((await image.isThere()) ? "is right" : "make"),
      act: image.copy,
    },
    {
      name: `The search index's server, a Container of the size ${size}`,
      costs: costsOf(size),
      inspect: async () => ((await findContainer({ cf, in: account })) ? "is right" : "make"),
      act: async () => {}, // Wrangler makes it with the Worker.
    },
    {
      name: `The Worker ${WORKER}`,
      costs:
        "$5 for the account's Workers Paid plan, which is chosen in the dashboard. The free plan stops a request after 10 ms of computing",
      inspect: async () => ((await settingsOf()) ? "is right" : "make"),
      act: deploy,
    },
    {
      name: "The account's Zero Trust team",
      costs: "nothing for up to 50 people",
      inspect: async () => {
        // Without a team it is refused. The token was seen to be allowed.
        const { auth_domain } = (await organizations.list(account).catch(orNone(undefined))) ?? {};
        team = teamOf(auth_domain);
        return team ? "is right" : "make";
      },
      act: async () => {
        try {
          const made = await organizations.create({ ...account, name: SHOWN_NAME });
          team = teamOf(made.auth_domain);
        } catch (error) {
          throw new SetupError(
            `${reasonOf(error)}\nOpen Zero Trust once at https://dash.cloudflare.com/?to=/:account/access and choose the Free plan.`,
          );
        }
      },
    },
    {
      name: "Codes by email as a way to sign in",
      inspect: async () => {
        if (!team) return "make";
        for (const { id, type } of await all(identityProviders.list(account)))
          if (type === "onetimepin") pin = id;
        return pin ? "is right" : "make";
      },
      act: async () => {
        const type = "onetimepin";
        const made = { ...account, name: "One-time PIN", type, config: {} } as const;
        pin = (await identityProviders.create(made)).id;
      },
    },
    {
      name: `The Access application in front of it, for the owner alone, with ${PUBLIC_PATHS.join(", ")} public`,
      inspect: async () => {
        app = team ? await findApp() : undefined;
        if (!app) return "make";
        const [policy, ...others] = app.policies ?? [];
        const isRight =
          isDeepStrictEqual(pathsOf(ours(app.destinations, host)), new Set(PUBLIC_PATHS)) &&
          isDeepStrictEqual(app.allowed_idps, [pin]) &&
          app.same_site_cookie_attribute === SAME_SITE &&
          !others.length &&
          policy?.decision === "allow" &&
          isDeepStrictEqual(policy.include, [{ email: { email: owner } }]) &&
          !policy.exclude?.length &&
          !policy.require?.length;
        return isRight ? "is right" : "change";
      },
      act: async () => {
        const include = [{ email: { email: owner } }];
        const policy = { name: "Owner", decision: "allow", precedence: 1, include };
        const rest = (app?.destinations ?? []).filter((one) => !ours([one], host));
        const wantedApp: ApplicationCreateParams.SelfHostedApplication = {
          ...account,
          type: "self_hosted",
          name: SHOWN_NAME,
          domain: host,
          destinations: [{ type: "public", uri: host, overrides: OVERRIDES }, ...rest],
          allowed_idps: pin ? [pin] : [],
          auto_redirect_to_identity: true,
          app_launcher_visible: false,
          http_only_cookie_attribute: true,
          same_site_cookie_attribute: SAME_SITE,
          session_duration: app?.session_duration ?? "720h",
          // The API takes a policy of the application's own here, which the SDK's type leaves out.
          policies: [policy as { id?: string }],
        };
        if (app?.id) await access.applications.update(app.id, wantedApp);
        else await access.applications.create(wantedApp);
        app = await findApp();
        if (!app?.aud) throw new SetupError("Cloudflare doesn't give the application back.");
      },
    },
    {
      name: "The Worker's code, keys and settings",
      inspect: async () =>
        (await settingsOf())?.tag === wanted().tag &&
        (await findContainer({ cf, in: account })) &&
        // Wrangler sets it last. Without it nothing looks after the index's server.
        (await cf.workers.scripts.schedules.get(WORKER, account)).schedules.length
          ? "is right"
          : "change",
      act: deploy,
    },
  ];

  for (const { name, costs, inspect, act } of parts) {
    try {
      const state = await inspect();
      const cost = costs && state === "make" ? ` A month: ${costs}.` : "";
      say(`${state.padEnd(8)}  ${name}.${cost}`);
      if (state !== "is right" && !dryRun) await act();
    } catch (error) {
      if (error instanceof SetupError) throw error;
      throw new SetupError(`${name}: ${reasonOf(error)}`);
    }
  }
  if (dryRun) return say("Nothing was changed.");

  const url = `https://${host}`;
  const session = keys["session-key"] ?? "";
  const feeder = keys["server-key"] ?? "";
  const wrong = await check({
    ...{ url, team: team ?? "", key: session, feeder, say, tag: wanted().tag },
    again: isDeployed ? undefined : deploy,
  });
  if (wrong.length)
    throw new SetupError(`The server is up, and not as it should be: ${wrong.join("; ")}.`);
  const address = join(folder, "server");
  if (
    (await readFile(address, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    })) !== `${url}\n`
  ) {
    await writeWhole(address, `${url}\n`);
  }
  await rm(join(folder, "local-only"), { force: true });
  const helper = `printf '{"Authorization":"Bearer %s"}' "$(cat ${quote(join(folder, "session-key"))})"`;
  const server = JSON.stringify({ type: "http", url: `${url}/mcp`, headersHelper: helper });
  say(`It works, as seen from outside. The page: ${url}/`);
  say(`For the feeder: GROVEMEMORY_SERVER=${url}`);
  say(`For connected sessions: ${toolCommand("connect", folder)} on`);
  say(
    `Only to give every session the tools: claude mcp add-json --scope user ${WORKER} ${quote(server)}`,
  );
}

const HOW_TO_MAKE_A_TOKEN = `Open https://dash.cloudflare.com/?to=/:account/r2/api-tokens and create an Account API token with Object Read & Write, for the bucket ${INDEX_BUCKET} alone. Save its token value, for you alone, as ${INDEX_TOKEN} in the settings' folder.`;

type Area = NonNullable<BucketCreateParams["locationHint"]>;
/** Where Cloudflare keeps a bucket. It never moves. */
function areaOf(bucket: { location?: string } | undefined) {
  if (bucket && !bucket.location)
    throw new SetupError("Cloudflare does not say where the bucket is. Nothing was deployed.");
  return bucket?.location?.toLowerCase();
}

/** The keys that a token stands for: https://developers.cloudflare.com/r2/api/tokens/ */
async function bucketKeyOf({ cf, in: account }: Account, value: string) {
  const headers = { Authorization: `Bearer ${value}` };
  const token = await cf.accounts.tokens.verify(account, { headers }).catch(orNone(undefined));
  const details = token && (await cf.accounts.tokens.get(token.id, account));
  const [policy, ...others] = details?.policies ?? [];
  const opens = Object.keys(policy?.resources ?? {});
  const isRight =
    token?.status === "active" &&
    !others.length &&
    policy?.effect === "allow" &&
    policy.permission_groups.some(({ name }) => name === "Workers R2 Storage Bucket Item Write") &&
    opens.length > 0 &&
    opens.every((name) => name.endsWith(`_${INDEX_BUCKET}`));
  if (!isRight)
    throw new SetupError(
      `The token in ${INDEX_TOKEN} is not one for that bucket alone.\n${HOW_TO_MAKE_A_TOKEN}`,
    );
  return { id: token.id, secret: createHash("sha256").update(value).digest("hex") };
}

export interface Destination {
  type?: string;
  uri?: string;
  overrides?: { path_pattern: string }[];
}
export const isSelfHosted = (
  app: ApplicationListResponse,
): app is ApplicationListResponse.SelfHostedApplication => app.type === "self_hosted";
/** The one of an application's destinations that is the whole address. */
export const ours = (destinations: readonly Destination[] | undefined, host: string) =>
  destinations?.find(({ type, uri }) => type === "public" && uri === host);
const pathsOf = (destination: Destination | undefined) =>
  new Set(destination?.overrides?.map(({ path_pattern }) => path_pattern));

export const hostOf = (subdomain: string) => `${WORKER}.${subdomain}.workers.dev`;
const teamOf = (domain: string | undefined) =>
  /^([a-z0-9-]+)\.cloudflareaccess\.com$/.exec(domain ?? "")?.[1];

/** What the Worker and its index's server are made of, without their settings. It goes nowhere. */
const bundle = (wrangler: Wrangler) =>
  inTemporary(async (folder) => {
    // Without the image, which Wrangler would build with Docker.
    await wrangler(["deploy", "--dry-run", "--containers-rollout", "none", "--outdir", folder]);
    const [config = "", ...rest] = await Promise.all(
      [
        join(ROOT, "wrangler.jsonc"),
        join(ROOT, "groveindex/Dockerfile"),
        // The names of the other files are made from what is in them, and stand in this one.
        join(folder, "worker.js"),
      ].map((file) => readFile(file, "utf8")),
    );
    const settings: Record<string, unknown> = JSON.parse(config).vars.GROVEINDEX_SETTINGS;
    return { code: config + rest.join(""), settings };
  });

export async function monthlyCosts() {
  const config = JSON.parse(await readFile(join(ROOT, "wrangler.jsonc"), "utf8"));
  return (
    "$5 Workers, " +
    costsOf(config.vars.GROVEINDEX_SETTINGS.SERVER_SIZE) +
    ", plus storage above 10 GB."
  );
}

if (import.meta.main)
  await main(async () => {
    const { values } = parseArgs({
      options: {
        check: { type: "boolean" },
        owner: { type: "string" },
        "dry-run": { type: "boolean" },
        subdomain: { type: "string" },
        "new-keys": { type: "boolean" },
      },
    });
    if (values.check) {
      if (Object.keys(values).length !== 1) throw new SetupError("Use --check on its own.");
      await bundle(
        runWrangler({
          PATH: process.env.PATH,
          CLOUDFLARE_CF_FETCH_ENABLED: "false",
          WRANGLER_SEND_METRICS: "false",
        }),
      );
      console.log("Local deployment check passed. The Worker builds.");
      return;
    }
    const owner = z.email().safeParse(values.owner?.trim().toLowerCase());
    if (!owner.success) throw new SetupError("Give the owner's email address with --owner.");
    console.log("Cloudflare per month: " + (await monthlyCosts()));
    const account = await openAccount(process.env);
    await deployServer({
      account,
      wrangler: runWrangler(process.env, account),
      folder: settingsFolder(process.env),
      owner: owner.data,
      dryRun: values["dry-run"],
      subdomain: values.subdomain,
      newKeys: values["new-keys"],
    });
  });
