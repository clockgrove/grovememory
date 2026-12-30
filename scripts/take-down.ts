/**
 * Takes down what `deploy.ts` made: the Worker with its settings, the search index with its server
 * and bucket, the Access application, this computer's keys and, only when its name is typed, the
 * bucket with the record.
 *
 *     node scripts/take-down.ts
 *
 * It takes CLOUDFLARE_API_TOKEN and GROVEMEMORY_CONFIG_DIR. What the account can use for other things
 * stays, and costs nothing: its address under workers.dev, its Zero Trust team and the codes by email.
 */
import { save } from "../src/installation.ts";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  type Account,
  all,
  BUCKET,
  findContainer,
  INDEX_BUCKET,
  main,
  openAccount,
  orMissing,
  orNone,
  reasonOf,
  runWrangler,
  settingsFolder,
  WORKER,
  type Wrangler,
} from "./cloudflare.ts";
import { COPIES } from "./image.ts";
import { FILES, hostOf, isSelfHosted, ours } from "./deploy.ts";

export async function takeDown({
  account: { cf, in: account },
  wrangler,
  folder,
  ask,
  say = console.log,
}: {
  account: Account;
  wrangler: Wrangler;
  folder: string;
  ask: (question: string) => Promise<string>;
  say?: (line: string) => void;
}): Promise<void> {
  const { applications } = cf.zeroTrust.access;
  const deleteBucket = async (name: string) => {
    const objects = `/accounts/${account.account_id}/r2/buckets/${name}/objects`;
    if (await cf.r2.buckets.get(name, account).catch(orMissing)) {
      for (;;) {
        const page = await cf.r2.buckets.objects.list(name, { ...account, per_page: 1000 });
        const names = page.result.flatMap(({ key }) => (key ? [key] : []));
        if (!names.length) break;
        await cf.delete(objects, { body: names });
      }
      await cf.r2.buckets.delete(name, account);
    }
    say(`gone  The bucket ${name}.`);
  };
  // The page refuses everyone once the Worker is gone, so Access goes after it.
  // Without `force` Cloudflare may refuse, as it has Durable Objects, which go with it.
  await cf.workers.scripts.delete(WORKER, { ...account, force: true }).catch(orMissing);
  say(`gone  The Worker ${WORKER}, with its Durable Objects, keys and settings.`);

  // It costs as long as it runs. The Worker, which would start it again, is gone.
  const server = await findContainer({ cf, in: account });
  if (server) await cf.containers.applications.delete(server.id, account).catch(orMissing);
  say("gone  The search index's server.");
  const named = ["--filter", `^${COPIES}$`, "--json"];
  try {
    const listed = await wrangler(["containers", "images", "list", ...named]);
    for (const { name, tags } of JSON.parse(listed) as { name: string; tags: string[] }[])
      for (const tag of tags)
        await wrangler(["containers", "images", "delete", `${name}:${tag}`, "--skip-confirmation"]);
    say("gone  The copies of its image.");
  } catch (error) {
    // They cost nothing, so all the rest is taken down first.
    say(`yours The copies of its image, ${COPIES}, in the registry. ${reasonOf(error)}`);
  }
  await deleteBucket(INDEX_BUCKET);

  const has = await cf.workers.subdomains.get(account).catch(orNone(undefined));
  const isTeam = await cf.zeroTrust.organizations.list(account).catch(orNone(undefined));
  if (has?.subdomain && isTeam)
    for (const app of await all(applications.list(account)))
      if (isSelfHosted(app) && app.id && ours(app.destinations, hostOf(has.subdomain)))
        await applications.delete(app.id, account).catch(orMissing);
  say("gone  The Access application.");

  await save(join(folder, "local-only"), "");
  say("Unset GROVEMEMORY_SERVER and run grovememory setup to keep reading on this computer alone.");
  for (const file of FILES) await rm(join(folder, file), { force: true });
  say("gone  This computer's keys.");
  say(
    `yours The token for ${INDEX_BUCKET}. Delete it: it opens nothing now, and would open a new bucket of that name. https://dash.cloudflare.com/?to=/:account/r2/api-tokens`,
  );

  if (!(await cf.r2.buckets.get(BUCKET, account).catch(orMissing)))
    return say(`gone  The bucket ${BUCKET}.`);
  const answer = await ask(
    `The bucket ${BUCKET} has the server's whole record, its events and its summaries. Type its name to delete all of it for good, or anything else to keep it: `,
  );
  if (answer.trim() !== BUCKET) return say(`kept  The bucket ${BUCKET}.`);
  await deleteBucket(BUCKET);
}

if (import.meta.main)
  await main(async () => {
    const folder = settingsFolder(process.env);
    const account = await openAccount(process.env);
    const wrangler = runWrangler(process.env, account);
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      await takeDown({ account, wrangler, folder, ask: (question) => terminal.question(question) });
    } finally {
      terminal.close();
    }
  });
