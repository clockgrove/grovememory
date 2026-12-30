import { WEEK } from "../../src/benefit.ts";
import { Event } from "../../src/usage.ts";

export const when = (week: number) => new Date(Date.UTC(2031, 0, 1) + week * WEEK).toISOString();
export function events(w = 10, t = 30, active = true) {
  const all: Event[] = [];
  for (let i = 0; i < 60; i++) {
    const session = "s" + i,
      decision = "d" + i,
      held = i < 20;
    const base = { v: 1, session };
    all.push(
      Event.parse({
        ...base,
        source: "hook",
        kind: "told",
        at: when(0),
        on: "SessionStart",
        messages: [],
        decisions: active && held ? [] : [decision],
        left: 0,
        characters: 1,
        draws: [
          {
            decision,
            eligible: true,
            chance: 0.333,
            holdBack: held,
            cost: "low",
            ...(active && { run: when(0) }),
          },
        ],
      }),
    );
    for (const role of ["one", "other"])
      all.push(
        Event.parse({
          ...base,
          at: when(1),
          kind: "assessment",
          source: "feeder",
          extract: "x" + i,
          subject: decision,
          role,
          model: "maker/" + role,
          wording: "s3",
          answer: (held ? i < w : i - 20 < t) ? "by" : "against",
          validity: "holds",
        }),
      );
  }
  return all;
}
