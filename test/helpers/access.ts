/** Stands in for Cloudflare Access: signs tokens with keys made for the test, and gives its key set. */
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import type { SignInSettings } from "../../src/sign-in.ts";

const ISSUER = "https://example-team.cloudflareaccess.com";
const AUDIENCE = "0a".repeat(32);
const OWNER = "owner@example.com";

export const SETTINGS = {
  GROVEMEMORY_ACCESS_TEAM: "example-team",
  GROVEMEMORY_ACCESS_AUD: AUDIENCE,
  GROVEMEMORY_OWNER_EMAIL: OWNER,
} satisfies SignInSettings;

/** A key, with a function that signs the owner's token with it, changed by `claims`. */
export async function makeKey(kid: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const sign = (claims: JWTPayload = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const good = { iss: ISSUER, aud: [AUDIENCE], email: OWNER, nbf: now - 5, exp: now + 600 };
    return new SignJWT({ ...good, ...claims })
      .setProtectedHeader({ alg: "RS256", kid })
      .sign(privateKey);
  };
  return { sign, jwk: { ...(await exportJWK(publicKey)), kid, alg: "RS256", use: "sig" } };
}
type Key = Awaited<ReturnType<typeof makeKey>>;

/** Answers for the team's key set with `keys()`, or as a server that fails when it gives none. */
export function serveKeys(keys: () => Key[] | undefined) {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!new URL(url).hostname.endsWith(".cloudflareaccess.com")) return real(input, init);
    const set = url === `${ISSUER}/cdn-cgi/access/certs` ? keys() : undefined;
    return set
      ? Response.json({ keys: set.map(({ jwk }) => jwk) })
      : new Response(null, { status: 500 });
  };
  return () => {
    globalThis.fetch = real;
  };
}

export const withToken = (token: string) => ({ "Cf-Access-Jwt-Assertion": token });
