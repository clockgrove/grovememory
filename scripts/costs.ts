import { URL } from "node:url";
import { readFile } from "node:fs/promises";
import { SetupError } from "../src/failure.ts";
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

export async function monthlyCosts() {
  const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  return (
    "$5 Workers, " +
    costsOf(config.vars.GROVEINDEX_SETTINGS.SERVER_SIZE) +
    ", plus storage above 10 GB."
  );
}
