/** The server's keys for tests, each with a secret made from its id. */
import { createHash } from "node:crypto";

export const entry = (keyId: string, scope: string) => ({
  ...{ tenantId: "default", keyId, scope, label: "" },
  secretHash: createHash("sha256").update(`${keyId}-secret`).digest("hex"),
});
export const keyOf = (keyId: string, secret = `${keyId}-secret`) =>
  `gidx_default_${keyId}_${secret}`;
export const secrets = (...keys: object[]) => ({ GROVEMEMORY_KEYS: JSON.stringify(keys) });
