/**
 * Invented messages for two borders that a reader easily gets wrong, from both sides: a question that
 * only wants an answer beside one that asks for something, and a remark on how something is to look
 * beside one on a fault or a complaint. `evals/score-remarks.ts` reads each with the real models.
 */

export interface Remark {
  kind: "a question" | "a request put as a question" | "a remark on a detail" | "a complaint";
  /** Whoever changes the words of `src/read-message.ts` goes by the others, and not by these. */
  isCheck?: true;
  answering: string;
  text: string;
  /** What the session wrote next. */
  reply: string;
  next: string;
}

const NEXT = "How far is the fence?";

export const REMARKS: Remark[] = [
  {
    kind: "a question",
    answering: "The varnish is here, three tins of it.",
    text: "Does it also hold on the metal parts?",
    reply: "Good question. I'm testing it on a spare hinge now.",
    next: NEXT,
  },
  {
    kind: "a question",
    answering: "All panels are up on the boat.",
    text: "What gave me trouble on my last boat was damp behind the panels.\n\nIs ours open to the air everywhere?",
    reply: "There are two vents on each side. I'm looking at whether the bow has one too.",
    next: NEXT,
  },
  {
    kind: "a question",
    answering: "The gutter is next.",
    text: "Would the old ladder reach up there?",
    reply: "Measuring both.",
    next: NEXT,
  },
  {
    kind: "a question",
    isCheck: true,
    answering: "The four raised beds are filled.",
    text: "I once lost a whole summer's lettuce to slugs. Do raised beds keep them out?",
    reply: "Mostly. I'm going round all four to see whether there are gaps.",
    next: NEXT,
  },
  {
    kind: "a question",
    isCheck: true,
    answering: "The new lock is in.",
    text: "Did anybody try it from the inside?",
    reply: "Not yet. Trying it from both sides now.",
    next: NEXT,
  },
  {
    kind: "a question",
    isCheck: true,
    answering: "Both benches stand on the terrace.",
    text: "How much do they weigh together?",
    reply: "I'll put them on the scales and tell you.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    answering: "The front door is done.",
    text: "Can you sand the back door today too?",
    reply: "Yes, starting on it.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    answering: "I have cut two spare keys.",
    text: "Could we keep all spare keys in the kitchen from now on?",
    reply: "They hang in the kitchen now.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    answering: "The paint for the pond wall is here.",
    text: "Can you find out from the maker whether it harms fish?",
    reply: "Writing to them now.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    isCheck: true,
    answering: "Pine is sold out until May.",
    text: "Would you ask the timber yard what oak costs?",
    reply: "Calling them.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    isCheck: true,
    answering: "Half the boards are nailed on, and some are loose already.",
    text: "Why don't we just use screws for all of them?",
    reply: "Agreed. I'm taking the nails out and use screws throughout.",
    next: NEXT,
  },
  {
    kind: "a request put as a question",
    isCheck: true,
    answering: "The shed is tidy.",
    text: "Mind going over all its hinges for rust?",
    reply: "On it.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    answering: "The signs for the beds are up. Next is the hose.",
    text: "One small thing about the signs. The plants' names are all in capitals.",
    reply: "The hose reaches the last bed now.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    answering: "All drawers have their fronts.",
    text: "Looks good. The handles aren't centred on the narrow ones, though.",
    reply: "The doors are next. I'm cutting them now.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    answering: "Here is this week's watering list.",
    text: "These lists still have the year in every date.",
    reply: "I've taken it out.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    isCheck: true,
    answering: "The invitations are printed.",
    text: "Lovely. The guests' names are a bit too big on them.",
    reply: "The envelopes come tomorrow.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    isCheck: true,
    answering: "The price tags for the stall are ready.",
    text: "A detail on the tags: you can hardly read the cents, they are so small.",
    reply: "The stall is booked for Saturday.",
    next: NEXT,
  },
  {
    kind: "a remark on a detail",
    isCheck: true,
    answering: "The shelves are up in all three rooms.",
    text: "The brackets show from the front.",
    reply: "Right. I'm moving them to where nobody sees them.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    answering: "The hedge is cut.",
    text: "The gate doesn't close any more.",
    reply: "A hinge was bent. It closes again.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    answering: "I'm still on the first wall.",
    text: "That took you all afternoon!",
    reply: "The old paint came off slowly. The second wall goes faster.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    answering: "Both posts are painted.",
    text: "The left one is still wet.",
    reply: "It needs another hour.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    isCheck: true,
    answering: "The beds are watered.",
    text: "The pump has stopped again.",
    reply: "There was sand in it. It runs.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    isCheck: true,
    answering: "The varnish stands by the door.",
    text: "I can't get the lid off this thing",
    reply: "Warm it with your hands first.",
    next: NEXT,
  },
  {
    kind: "a complaint",
    isCheck: true,
    answering: "The delivery comes on Friday.",
    text: "Friday, again. Unbelievable.",
    reply: "I've asked them for a refund of the fee.",
    next: NEXT,
  },
];
