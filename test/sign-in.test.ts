import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { type SignInSettings, signIn } from "../src/sign-in.ts";
import { makeKey, SETTINGS, serveKeys, withToken } from "./helpers/access.ts";

const [key, next, foreign] = [await makeKey("one"), await makeKey("two"), await makeKey("one")];
let served: (typeof key)[] | undefined = [key];
after(serveKeys(() => served));
afterEach(() => {
  served = [key];
});

/** Whether it lets the token in. One that throws refuses, as in `src/page.ts`. */
const opens = async (token: string | undefined, identify = signIn(SETTINGS)) => {
  const headers = token === undefined ? {} : withToken(token);
  try {
    const caller = await identify(new Request("https://memory.example/", { headers }));
    return caller?.owner === true;
  } catch {
    return false;
  }
};

test("only a whole token of the owner opens the page", async () => {
  assert.equal(await opens(await key.sign()), true);
  assert.equal(await opens(await key.sign({ email: "Owner@Example.com" })), true);

  const now = Math.floor(Date.now() / 1000);
  const wrong = {
    none: undefined,
    empty: "",
    "another key under the same id": await foreign.sign(),
    "another application": await key.sign({ aud: ["0b".repeat(32)] }),
    "no application": await key.sign({ aud: undefined }),
    "another team": await key.sign({ iss: "https://other.cloudflareaccess.com" }),
    "over since a minute": await key.sign({ exp: now - 60 }),
    "never over": await key.sign({ exp: undefined }),
    "not yet": await key.sign({ nbf: now + 60 }),
    "another person": await key.sign({ email: "other@example.com" }),
    "no person": await key.sign({ email: undefined }),
    "a list of people": await key.sign({ email: [SETTINGS.GROVEMEMORY_OWNER_EMAIL] }),
  };
  for (const [name, token] of Object.entries(wrong)) assert.equal(await opens(token), false, name);
});

test("a setting that is missing or wrong opens nothing", async () => {
  const token = await key.sign();
  const typed = { ...SETTINGS, GROVEMEMORY_OWNER_EMAIL: " Owner@example.com " };
  assert.equal(await opens(token, signIn(typed)), true);
  for (const name of Object.keys(SETTINGS) as (keyof SignInSettings)[])
    for (const value of [undefined, "", "other"])
      assert.equal(await opens(token, signIn({ ...SETTINGS, [name]: value })), false, name);
  // A token that names nobody is not the owner's when no owner is set either.
  const nobody = await key.sign({ email: "" });
  assert.equal(await opens(nobody, signIn({ ...SETTINGS, GROVEMEMORY_OWNER_EMAIL: "" })), false);
});

test("it follows the team's keys as they change, and opens nothing without them", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const identify = signIn(SETTINGS);
  served = undefined;
  assert.equal(await opens(await key.sign(), identify), false);
  served = [key];
  assert.equal(await opens(await key.sign(), identify), true);

  served = [next];
  t.mock.timers.tick(60_000);
  assert.equal(await opens(await next.sign(), identify), true);
  assert.equal(await opens(await key.sign(), identify), false);
});

test("an unknown key cannot refresh a fresh set", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const identify = signIn(SETTINGS);
  assert.equal(await opens(await key.sign(), identify), true);
  served = [next];
  t.mock.timers.tick(29_000);
  assert.equal(await opens(await next.sign(), identify), false);
  t.mock.timers.tick(2_000);
  // Even a familiar key id must use the refreshed set after expiry.
  assert.equal(await opens(await key.sign(), identify), false);
  assert.equal(await opens(await next.sign(), identify), true);
});

test("sign-in diagnostics report each failure kind once per verifier", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => lines.push(line));
  const token = await key.sign();
  const missing = signIn({});
  const identify = signIn(SETTINGS);
  const wrongAudience = await key.sign({ aud: ["0b".repeat(32)] });
  served = undefined;
  for (let i = 0; i < 2; i++) {
    assert.equal(await opens(token, missing), false);
    assert.equal(await opens(token, identify), false);
  }
  served = [key];
  for (let i = 0; i < 2; i++) {
    assert.equal(await opens(wrongAudience, identify), false);
  }
  assert.equal(await opens(token, identify), true);
  assert.deepEqual(lines, [
    "sign-in: ZodError",
    "sign-in: JOSEError",
    "sign-in: JWTClaimValidationFailed",
  ]);
});
