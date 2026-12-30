/** What the owner's page is made from, in the server's bucket: the files of `daily/` and `control/off`. */
import type { R2Bucket } from "@cloudflare/workers-types";
import type { Before } from "./before.ts";
import { dayIn, daysBefore } from "./days.ts";
import type { Daily } from "./daily.ts";
import type { PageStore } from "./page-data.ts";
import type { MemoryRecord } from "./record.ts";

export const OFF = "control/off";
/** What `src/before.ts` counted. It sorts after every day, so a list of days ends before it. */
export const BEFORE = "daily/before.json";

/** Whether the owner has the memory on. It is, unless they switched it off. */
export const isOn = async (bucket: R2Bucket) => (await bucket.head(OFF)) === null;

async function dayKeys(bucket: R2Bucket, from: string, to: string) {
  const { objects } = await bucket.list({ prefix: "daily/", startAfter: `daily/${from}` });
  return objects.map(({ key }) => key).filter((key) => key <= `daily/${to}.json`);
}

/** The same window as the page, reading only the newest summary for tools. */
export async function summaryZone(bucket: R2Bucket) {
  const today = dayIn("UTC");
  const key = (await dayKeys(bucket, daysBefore(today, 31), daysBefore(today, -1))).at(-1);
  const latest = key && (await bucket.get(key));
  return latest ? (await latest.json<Daily>()).timeZone : "UTC";
}

/** `turned` is called once the switch was turned. */
export function pageStoreIn(
  bucket: R2Bucket,
  record: MemoryRecord,
  turned: () => void,
): Omit<PageStore, "heard"> {
  return {
    record,
    async days(from, to) {
      const days = await dayKeys(bucket, from, to);
      const found = await Promise.all(days.map((key) => bucket.get(key)));
      return Promise.all(found.flatMap((day) => (day ? [day.json<Daily>()] : [])));
    },
    before: async () => (await bucket.get(BEFORE))?.json<Before>(),
    isOn: () => isOn(bucket),
    async turn(on) {
      await (on ? bucket.delete(OFF) : bucket.put(OFF, ""));
      turned();
    },
  };
}
