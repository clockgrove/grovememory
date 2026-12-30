/**
 * Lets the owner in to the page, once they have signed in with Cloudflare Access. The Worker checks
 * the owner before forwarding a page request to the memory.
 *
 * Access sends a signed token with each request that it lets through. It is checked here in full, so
 * a request that came past Access, or through one that is set up wrong, opens nothing. Neither does
 * a setting that is missing or not whole, or a key set that can't be read.
 */
import { createRemoteJWKSet, errors, type JWTVerifyGetKey, jwtVerify } from "jose";
import { z } from "zod";
import { kindOf } from "./failure.ts";
import type { Identify } from "./page.ts";

const text = z.string().trim().toLowerCase();
const Settings = z.object({
  /** The team's name in Cloudflare: the part before `.cloudflareaccess.com`. */
  GROVEMEMORY_ACCESS_TEAM: text.regex(/^[a-z0-9-]+$/),
  /** The application's own audience tag. */
  GROVEMEMORY_ACCESS_AUD: text.regex(/^[a-f0-9]{64}$/),
  GROVEMEMORY_OWNER_EMAIL: text.pipe(z.email()),
});
export type SignInSettings = Partial<z.input<typeof Settings>>;

const FRESH_MS = 30_000;

/** Reuse the verifier to keep the team's keys until they expire. */
export function signIn(settings: SignInSettings): Identify {
  let keys: JWTVerifyGetKey | undefined;
  const verify: Identify = async (request) => {
    const token = request.headers.get("Cf-Access-Jwt-Assertion");
    if (token === null) return undefined;
    const set = Settings.parse(settings);
    const issuer = `https://${set.GROVEMEMORY_ACCESS_TEAM}.cloudflareaccess.com`;
    keys ??= createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer), {
      // An unknown key id must not trigger a reload while the set is fresh.
      cacheMaxAge: FRESH_MS,
      cooldownDuration: FRESH_MS,
    });
    const { payload } = await jwtVerify(token, keys, {
      issuer,
      audience: set.GROVEMEMORY_ACCESS_AUD,
      requiredClaims: ["exp"],
    });
    const { email } = payload;
    const isOwner =
      typeof email === "string" && email.toLowerCase() === set.GROVEMEMORY_OWNER_EMAIL;
    return isOwner ? { owner: true } : undefined;
  };

  const reported = new Set<string>();
  return async (request) => {
    try {
      return await verify(request);
    } catch (error) {
      if (
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JOSENotSupported ||
        error instanceof errors.JOSEAlgNotAllowed
      )
        return undefined;

      // Never log a token or message, and never repeat a diagnosis for these settings.
      const kind = kindOf(error);
      if (!reported.has(kind)) {
        reported.add(kind);
        console.error(`sign-in: ${kind}`);
      }
      return undefined;
    }
  };
}
