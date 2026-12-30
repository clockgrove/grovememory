/** Sets the server up with Wrangler itself, against an API made for the test, and looks at the Worker. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createTestHarness } from "wrangler";
import { checkServer } from "../../scripts/check-server.ts";
import { openAccount, runWrangler } from "../../scripts/cloudflare.ts";
import { accountImage } from "../../scripts/image.ts";
import { deployServer } from "../../scripts/deploy.ts";
import { fakeCloudflare, INDEX_TOKEN } from "../helpers/cloudflare.ts";
import { workerWith } from "../helpers/worker.ts";

const cloud = await fakeCloudflare();
const home = await mkdtemp(join(tmpdir(), "grovememory-test-"));
await writeFile(join(home, "index-token"), INDEX_TOKEN, { mode: 0o600 });
after(async () => {
  cloud.stop();
  await rm(home, { recursive: true });
});

test("what it deploys with Wrangler is right on the next run, and answers as it should", async () => {
  const account = await openAccount(cloud.env);
  // Someone signed in with Wrangler here, and that sign-in may not make Containers.
  const env = { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, ...cloud.env };
  const signIn = join(home, ".wrangler/config");
  await mkdir(signIn, { recursive: true });
  await writeFile(
    join(signIn, "default.toml"),
    'oauth_token = "old"\nrefresh_token = "old"\nexpiration_time = "2999-01-01T00:00:00.000Z"\nscopes = ["account:read"]\n',
  );
  const { reference } = await accountImage(account);
  const image = { reference, isThere: async () => true, copy: async () => {} };
  const run = () =>
    deployServer({
      ...{ account, image, folder: home, owner: "a@example.com" },
      wrangler: runWrangler(env, account),
      ...{ subdomain: "example", say: () => {}, check: look },
    });
  const look: typeof checkServer = async (server) => {
    const secrets = cloud.has.worker?.secrets ?? {};
    const worker = createTestHarness({ workers: [workerWith(secrets)] });
    try {
      const { url } = await worker.listen();
      /** Lets through what Access was told to, and sends the rest to the sign-in. */
      const access: typeof fetch = async (input, init) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        const open = cloud.has.apps[0]?.destinations[0]?.overrides?.some(({ path_pattern }) =>
          path_pattern.endsWith("*")
            ? pathname.startsWith(path_pattern.slice(0, -1))
            : pathname === path_pattern,
        );
        const Location = `https://${server.team}.cloudflareaccess.com/cdn-cgi/access/login`;
        return open
          ? fetch(new URL(pathname, url), init)
          : new Response(null, { status: 302, headers: { Location } });
      };
      const seen = (key: string) =>
        checkServer({ ...server, key }, { fetch: access, forMs: 0, startMs: 0 });
      const down = "the search index has not started, and the Worker's log says why";
      assert.deepEqual(await seen("gidx_default_x_y"), [
        "/mcp does not take the session's key",
        down,
      ]);
      assert.deepEqual(await seen(server.key), [down]);
      return [];
    } finally {
      await worker.close();
    }
  };
  await run();
  // Wrangler had Cloudflare get that image ready, and made the Container.
  assert.deepEqual([cloud.has.image, cloud.has.container], [reference, true]);
  // Failures are kept, and no request with its address and headers.
  assert.deepEqual(cloud.has.worker?.observability, {
    enabled: true,
    logs: { enabled: true, invocation_logs: false },
    traces: { enabled: false },
  });
  cloud.changes.length = 0;
  await run();
  assert.deepEqual(cloud.changes, []);
});
