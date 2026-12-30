/** The days of one time zone, as their owner counts them. The record's own times are UTC. */

/** The zone GROVEMEMORY_TIME_ZONE names, such as `Europe/Lisbon`, or this machine's. */
export function timeZoneOf(env: NodeJS.ProcessEnv = process.env): string {
  const zone = env.GROVEMEMORY_TIME_ZONE || Temporal.Now.timeZoneId();
  try {
    dayIn(zone);
  } catch (cause) {
    throw new Error("GROVEMEMORY_TIME_ZONE is no time zone. Name one such as Europe/Lisbon.", {
      cause,
    });
  }
  return zone;
}

/** The day it is in a zone, now or at a UTC time. */
export const dayIn = (zone: string, at = new Date().toISOString()): string =>
  Temporal.Instant.from(at).toZonedDateTimeISO(zone).toPlainDate().toString();

/** The day so many calendar days before another, however many hours those had. */
export const daysBefore = (day: string, days: number): string =>
  Temporal.PlainDate.from(day).subtract({ days }).toString();

/** The last moment of a day of a zone, in UTC. */
export const endOf = (day: string, zone: string): string => {
  const next = Temporal.PlainDate.from(day).add({ days: 1 }).toZonedDateTime(zone);
  return new Date(next.epochMilliseconds - 1).toISOString();
};

/** The UTC time of a time with its zone, or of the start of a day of `zone`. Throws at any other. */
export function momentOf(time: string, zone: string): string {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(time);
  const { epochMilliseconds } = isDay
    ? Temporal.PlainDate.from(time).toZonedDateTime(zone)
    : Temporal.Instant.from(time);
  return new Date(epochMilliseconds).toISOString();
}

/** Whether a UTC time is in a day of a zone, which has 23 or 25 hours when the clocks change. */
export function inDay(day: string, zone: string): (at: string) => boolean {
  const date = Temporal.PlainDate.from(day);
  const [from, to] = [date, date.add({ days: 1 })].map((one) =>
    new Date(one.toZonedDateTime(zone).epochMilliseconds).toISOString(),
  ) as [string, string];
  return (at) => at >= from && at < to;
}
