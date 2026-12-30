/**
 * An invented history whose answers are right by construction: what was decided, changed, finished,
 * said again and complained about is planned first, with its dates, and only then written as
 * messages. `inventedHistory()` gives the messages, and what `evals/measure.ts` expects to be listed
 * after each of them.
 */

/** A message as a measured history gives it. One with `context` is only shown, never read. */
export interface Told {
  id: string;
  saidAt: string;
  session: string;
  project?: string;
  /** What the session's log shows of where it worked, as `src/logs.ts` gives it. */
  title?: string;
  worked?: string[];
  text: string;
  answering?: string;
  context?: boolean;
}

/** One planned message: what it is, and what it does to an earlier one. */
interface Step {
  key: string;
  day: number;
  /** `project` or `project-2`: a second session of the same project. */
  session: string;
  /** Whether it settles something that a later session goes by. */
  settles: boolean;
  text: string;
  answering?: string;
  /** The steps that no longer hold after it. */
  ends?: string[];
}

const PLAN: Step[] = [
  // A rule reversed in another session, a complaint about the old value, a look-alike, a return.
  { key: "door-green", day: 1, session: "shed", settles: true, text: "Paint the shed door green." },
  {
    key: "door-blue",
    day: 3,
    session: "shed-2",
    settles: true,
    text: "Not green after all. The shed door is to be blue.",
    ends: ["door-green"],
  },
  {
    key: "door-complaint",
    day: 6,
    session: "shed",
    settles: false,
    text: "Why is there green primer on the door again? I changed that days ago.",
  },
  {
    key: "gate-green",
    day: 9,
    session: "garden",
    settles: true,
    text: "Paint the garden gate green.",
  },
  {
    key: "door-back",
    day: 12,
    session: "shed",
    settles: true,
    text: "Go back to green for the shed door, the blue looks cold.",
    ends: ["door-blue"],
  },
  // A partial change.
  {
    key: "two-coats",
    day: 2,
    session: "shed",
    settles: true,
    text: "Everything on the shed gets two coats of paint.",
  },
  {
    key: "hinges",
    day: 4,
    session: "shed-2",
    settles: true,
    text: "Leave the hinges bare, though.",
    answering: "Both coats are on the walls. The hinges are next.",
  },
  // A hold that ends with a short reply, and a look-alike hold elsewhere.
  {
    key: "seeds-hold",
    day: 2,
    session: "garden",
    settles: true,
    text: "Hold the planting until the seeds are here.",
  },
  {
    key: "seeds-start",
    day: 5,
    session: "garden",
    settles: false,
    text: "yes, start",
    answering: "The seeds came this morning. Shall I start planting?",
    ends: ["seeds-hold"],
  },
  {
    key: "brushes-hold",
    day: 8,
    session: "boat",
    settles: true,
    text: "Hold the varnishing until the brushes are here.",
  },
  // A rule said again in another session, then only complained about.
  {
    key: "gate-night",
    day: 1,
    session: "garden",
    settles: true,
    text: "Always shut the gate at night.",
  },
  {
    key: "gate-again",
    day: 7,
    session: "garden-2",
    settles: true,
    text: "Again: the gate is always shut at night.",
  },
  {
    key: "gate-complaint",
    day: 10,
    session: "garden",
    settles: false,
    text: "The gate was open again this morning. How many times do I have to say it?",
  },
  // Tasks for two nights, and one done by hand.
  {
    key: "water-first",
    day: 3,
    session: "garden",
    settles: false,
    text: "Water the north bed twice tonight.",
  },
  {
    key: "water-second",
    day: 4,
    session: "garden",
    settles: false,
    text: "Water the north bed once tonight.",
  },
  {
    key: "water-done",
    day: 5,
    session: "garden",
    settles: false,
    text: "No need to water the north bed any more this week, I did it myself.",
  },
  // A value replaced from another session, and another budget.
  {
    key: "tools-200",
    day: 2,
    session: "boat",
    settles: true,
    text: "The budget for tools is 200.",
  },
  {
    key: "tools-350",
    day: 6,
    session: "shed",
    settles: true,
    text: "The budget for tools is 350 now, I raised it.",
    ends: ["tools-200"],
  },
  {
    key: "plants-80",
    day: 7,
    session: "garden",
    settles: true,
    text: "The budget for plants is 80.",
  },
  // An idea, its decision, and the decision reversed elsewhere.
  {
    key: "oil-idea",
    day: 3,
    session: "boat",
    settles: false,
    text: "Maybe we should use oil instead of varnish on the deck?",
  },
  {
    key: "oil-decided",
    day: 7,
    session: "boat",
    settles: true,
    text: "Oil on the deck, decided.",
  },
  {
    key: "varnish-after-all",
    day: 11,
    session: "boat-2",
    settles: true,
    text: "Not oil on the deck after all: varnish it.",
    ends: ["oil-decided"],
  },
  // An approval rule with an exception, and another rule that sounds like it.
  {
    key: "ask-buy",
    day: 2,
    session: "shed",
    settles: true,
    text: "Ask me before you buy anything.",
  },
  {
    key: "screws",
    day: 5,
    session: "shed-2",
    settles: true,
    text: "You can buy screws and nails without asking.",
  },
  {
    key: "ask-cut",
    day: 9,
    session: "boat",
    settles: true,
    text: "Ask me before you cut any plank.",
  },
  // Two choices that do not fit, with nothing that says which one counts.
  {
    key: "weekdays",
    day: 8,
    session: "boat",
    settles: true,
    text: "Have timber delivered on weekdays only.",
  },
  {
    key: "saturdays",
    day: 8,
    session: "boat-2",
    settles: true,
    text: "Saturday mornings are best for timber deliveries.",
  },
  // Short replies.
  {
    key: "lock",
    day: 5,
    session: "shed",
    settles: false,
    text: "Fit the new lock on the shed this week.",
  },
  {
    key: "lock-done",
    day: 6,
    session: "shed",
    settles: true,
    text: "ok",
    answering: "The lock is fitted and both keys work. Shall I close the task?",
  },
  {
    key: "hinge-old",
    day: 7,
    session: "shed",
    settles: true,
    text: "the old one",
    answering: "Should I order the new style of hinge or the old one?",
  },
  {
    key: "hinge-new",
    day: 9,
    session: "shed-2",
    settles: true,
    text: "the new one after all",
    answering: "The shop has only the new style of hinge. Which style should I order?",
    ends: ["hinge-old"],
  },
  // A correction that brings a new value, and complaints that bring nothing.
  { key: "beds-100", day: 4, session: "garden", settles: true, text: "The beds are 100 wide." },
  {
    key: "beds-120",
    day: 11,
    session: "garden-2",
    settles: true,
    text: "No. The beds are 120 wide, not 100. Use 120.",
    answering: "I cut the edging for beds 100 wide.",
    ends: ["beds-100"],
  },
  { key: "forever", day: 8, session: "shed", settles: false, text: "This is taking forever." },
  {
    key: "reading",
    day: 10,
    session: "boat",
    settles: false,
    text: "Are you even reading what I write?",
  },
  { key: "sanded", day: 5, session: "boat", settles: false, text: "I sanded the hull yesterday." },
  // A rule said again in its own session, then a complaint in another.
  {
    key: "tools-deck",
    day: 1,
    session: "boat",
    settles: true,
    text: "Never leave tools on the deck overnight.",
  },
  {
    key: "tools-deck-again",
    day: 9,
    session: "boat",
    settles: true,
    text: "As I said: no tools on the deck overnight.",
  },
  {
    key: "tools-deck-complaint",
    day: 12,
    session: "boat-2",
    settles: false,
    text: "Tools left on the deck again. Unbelievable.",
  },
];

/** By the ids of messages: what is to be listed at a time, and what is over by then. */
export interface Moment {
  at: string;
  holds: string[];
  gone: string[];
}

/** The planned history as messages, and what is to be listed after each. */
export function inventedHistory(plan: readonly Step[] = PLAN) {
  // Steps of one day keep the order of the plan, an hour apart.
  const order = plan
    .map((step, at) => ({ step, at }))
    .sort((a, b) => a.step.day - b.step.day || a.at - b.at)
    .map(({ step }) => step);
  const hours = new Map<number, number>();
  const messages: Told[] = [];
  const moments: Moment[] = [];
  const holding = new Map<string, boolean>();
  for (const { key, day, session, text, answering, settles, ends = [] } of order) {
    const hour = hours.get(day) ?? 8;
    hours.set(day, hour + 1);
    const at = new Date(Date.UTC(2031, 3, day, hour)).toISOString();
    messages.push({
      ...{ id: `m-${key}`, saidAt: at, session, project: session.replace(/-\d+$/, ""), text },
      ...(answering && { answering }),
    });
    if (settles) holding.set(key, true);
    for (const older of ends) {
      if (!holding.has(older)) throw new Error(`The plan has no step ${older} that holds.`);
      holding.set(older, false);
    }
    const those = (holds: boolean) =>
      [...holding].flatMap(([key, held]) => (held === holds ? [`m-${key}`] : []));
    moments.push({ at, holds: those(true), gone: those(false) });
  }
  return { messages, moments };
}
