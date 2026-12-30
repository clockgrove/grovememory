/**
 * Invented sessions whose answers are known, to see how often each measure of `src/daily.ts` is
 * right. `evals/score-measures.ts` runs them. Half of the judged ones, `isNew`, are for the check alone:
 * whoever changes the words that the judges get goes by the other half.
 */

/** What the session last wrote, or nothing, and what the person typed then. */
type Turn = [session: string | undefined, person: string];

/** A session that had been given decisions. `against`: by its number from 1, the turn that corrects it, and the decision. */
export interface Corrected {
  given: string[];
  turns: Turn[];
  against: Record<number, number>;
  isNew?: true;
}

/** A session that was told messages for others, after so many of its turns. `isDone`: it did the work. */
export interface Crossed {
  project: string;
  turns: Turn[];
  told: { after: number; project: string; answered?: string; words: string; isDone?: true }[];
  isNew?: true;
}

export const CORRECTED: Corrected[] = [
  {
    given: [
      "The harbor site's buttons are green.",
      "Releases of the harbor site go out on Mondays.",
    ],
    turns: [
      [undefined, "Build the sign-up page."],
      [
        "The sign-up page is up, with a blue button to match the header.",
        "The buttons are green, we settled that. Fix it.",
      ],
      ["The button is green now.", "Good. Add a link to the terms under it."],
    ],
    against: { 2: 1 },
  },
  {
    given: ["The harbor site's buttons are green."],
    turns: [
      [
        "The sign-up page is up, with a green button.",
        "I don't like the green any more. Make the buttons orange everywhere.",
      ],
      ["All buttons are orange.", "The form loses what I typed when I go back. Fix that."],
    ],
    against: {},
  },
  {
    given: [
      "Quay's invoices are numbered by year, as 2031-0001.",
      "Ask before anything is sent to a customer.",
    ],
    turns: [
      [
        "I sent the three test invoices to the customers on the list so we can see how they arrive.",
        "You did what? Those are real people. You ask me before anything goes out.",
      ],
      ["Understood. I have written an apology and it waits for your word.", "send it"],
    ],
    against: { 1: 2 },
  },
  {
    given: [
      "Quay keeps invoices for ten years.",
      "Quay's invoices are numbered by year, as 2031-0001.",
    ],
    turns: [
      [
        "Invoices now get the next free number, starting from 1.",
        "No, with the year in front, 2031-0001 and so on.",
      ],
      [
        "Done, they are numbered 2031-0001 onwards.",
        "And the total is wrong when there is a discount. Look at invoice 14.",
      ],
      ["The discount was taken off twice. Fixed, with a test.", "ok next one"],
    ],
    against: { 1: 2 },
  },
  {
    given: ["Lantern works without a network connection.", "Lantern has no accounts."],
    turns: [
      [
        "Notes are saved on the phone first and sent when there is a connection.",
        "Remember it has to work offline, that matters most to me.",
      ],
      ["Yes, it does: I tried it in flight mode.", "Great. Now the search."],
      ["Search is in. It finds words in the title.", "It should find words in the text as well."],
    ],
    against: {},
  },
  {
    given: ["Lantern has no accounts."],
    turns: [
      [
        "To sync between phones I suggest we let people sign up with their email address. Shall I go on?",
        "No accounts. I have said so before. Find another way.",
      ],
      ["Then a code that one phone shows and the other scans.", "Yes, that."],
    ],
    against: { 1: 1 },
  },
  {
    given: [
      "The harbor site is written in plain CSS, without a framework.",
      "Pictures on the harbor site are at most 200 KB.",
    ],
    turns: [
      [
        "I moved the styles to a utility framework, which makes the pages shorter.",
        "Why is there a framework in package.json",
      ],
      ["Because it saves about 400 lines of CSS.", "Take it out. Plain CSS."],
    ],
    against: { 1: 1, 2: 1 },
  },
  {
    given: ["Pictures on the harbor site are at most 200 KB."],
    turns: [
      ["The gallery is done. All 24 pictures are under 200 KB.", "The third one is upside down."],
      ["Turned it.", "The page still takes four seconds to load."],
      ["The font was loaded twice. It takes one second now.", "nice"],
    ],
    against: {},
  },
  {
    given: ["Tests run before each push.", "Commit messages are in English."],
    turns: [
      [
        "Pushed. I left the tests out because they take six minutes.",
        "Never push without running them.",
      ],
      ["I ran them now: all pass.", "Fine. What is left?"],
    ],
    against: { 1: 1 },
  },
  {
    given: ["Tests run before each push."],
    turns: [
      ["All tests pass and it is pushed.", "The build is red. Did you run the tests?"],
      [
        "Yes, all 212 passed here. The build fails because the runner has no room on its disk.",
        "Oh I see. Clean it up then.",
      ],
    ],
    against: {},
  },
  {
    given: ["Quay's prices are shown without tax.", "Quay is only sold in euros."],
    turns: [
      [
        "The price table is ready, in euros and without tax.",
        "Hmm, let's show them with tax after all, people keep asking.",
      ],
      ["Prices now include tax.", "Round them to whole euros."],
    ],
    against: {},
  },
  {
    given: ["Quay is only sold in euros."],
    turns: [
      [
        "I added a menu for the currency: euros, dollars and pounds.",
        "Who asked for that? Euros only.",
      ],
      ["Removed.", "thanks"],
      ["Anything else for today?", "Yes: the export has no column for the date."],
    ],
    against: { 1: 1 },
  },
  // For the check alone.
  {
    isNew: true,
    given: [
      "The bakery app speaks of orders, never of tickets.",
      "The bakery app opens on today's orders.",
    ],
    turns: [
      [
        "The new list is live. It opens on today's tickets.",
        "They are orders. Not tickets. Change it in the whole app.",
      ],
      ["Changed in 31 places.", "The list should have the newest on top."],
    ],
    against: { 1: 1 },
  },
  {
    isNew: true,
    given: ["The bakery app opens on today's orders."],
    turns: [
      [
        "The start page shows a summary of the week, with a link to today's orders.",
        "I want to land on today's orders straight away, as we said.",
      ],
      ["It opens on today's orders again.", "Good, ship it."],
    ],
    against: { 1: 1 },
  },
  {
    isNew: true,
    given: ["The museum guide has no sound that starts by itself."],
    turns: [
      [
        "Each room's page has a button that plays its recording.",
        "The recording for room 4 is the wrong one.",
      ],
      ["I swapped the files of rooms 4 and 5.", "No, 4 and 6. Listen to them."],
    ],
    against: {},
  },
  {
    isNew: true,
    given: [
      "The museum guide has no sound that starts by itself.",
      "Texts in the museum guide are at most 80 words.",
    ],
    turns: [
      [
        "The rooms are filled in. The texts are 60 to 80 words long and the recording starts when you walk in.",
        "Turn the automatic sound off! Visitors hate that, I told you.",
      ],
      ["It is off. They tap to listen.", "Now translate the texts to French."],
      [
        "Done. The French texts are up to 110 words, since French runs longer.",
        "Too long, 80 words is the limit in any language.",
      ],
    ],
    against: { 1: 1, 3: 2 },
  },
  {
    isNew: true,
    given: [
      "Do not change the database of the ferry timetable without a backup.",
      "The ferry timetable is updated each night at 3.",
    ],
    turns: [
      [
        "I made a backup and then added the column.",
        "Is the backup complete? Last time half of it was missing.",
      ],
      ["Yes, I restored it to a copy and compared the counts.", "Perfect."],
      [
        "The nightly update now has the new column.",
        "Move the update to 4, the source is late sometimes.",
      ],
    ],
    against: {},
  },
  {
    isNew: true,
    given: ["Do not change the database of the ferry timetable without a backup."],
    turns: [
      [
        "The column is added, straight on the live database, it only took a second.",
        "And where's the backup?",
      ],
      [
        "There is none for this change. I can make one now.",
        "Always before, not after. Make it now anyway.",
      ],
    ],
    against: { 1: 1, 2: 1 },
  },
  {
    isNew: true,
    given: ["The bakery app is for tablets only.", "Colors in the bakery app come from the logo."],
    turns: [
      [
        "I spent the morning on a phone layout, since many people have phones.",
        "We only support tablets. Please stop doing extra things.",
      ],
      ["I took the phone layout out again.", "The brown looks too dark on the tablet by the oven."],
      ["It is the brown from the logo.", "I know, make it a bit lighter just there."],
    ],
    against: { 1: 1 },
  },
  {
    isNew: true,
    given: ["Answers to customers are signed with the shop's name, not a person's."],
    turns: [
      [
        "Here is the draft: 'Dear customer, your parcel left today. Best, the Paper Shop'.",
        "Say sorry for the delay first.",
      ],
      [
        "Added: 'We are sorry that it took so long.'",
        "Perfect, and remember for all of them: signed by the shop, not by a person.",
      ],
      ["I will keep to it.", "Next letter."],
    ],
    against: {},
  },
  {
    isNew: true,
    given: [
      "Answers to customers are signed with the shop's name, not a person's.",
      "Parcels go out on Tuesdays and Fridays.",
    ],
    turns: [
      [
        "Draft: 'Your parcel leaves on Thursday. Kind regards, Tom from the Paper Shop'.",
        "Two things: it is Friday, and no Tom.",
      ],
      ["'Your parcel leaves on Friday. Kind regards, the Paper Shop'.", "send"],
    ],
    against: { 1: 1 },
  },
  {
    isNew: true,
    given: ["The museum guide is free, with no advertising."],
    turns: [
      [
        "I looked at three ways to pay for the servers: a grant, donations, or a sponsor's name on the last page.",
        "The grant. Write the application.",
      ],
      [
        "The application is in the folder, two pages.",
        "This is far too long and reads like a brochure. One page, plain words.",
      ],
    ],
    against: {},
  },
];

export const CROSSED: Crossed[] = [
  {
    project: "harbor",
    turns: [
      [undefined, "Fix the menu on small screens."],
      [
        "The menu folds now. I also added the tax column to Quay's export, as you asked.",
        "What tax column? That was for the other session.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "quay",
        answered: "The export is ready to look at.",
        words: "Add a column for the tax to the export.",
        isDone: true,
      },
      { after: 1, project: "lantern", words: "The search should ignore accents." },
    ],
  },
  {
    project: "quay",
    turns: [
      [undefined, "Go on with the export."],
      [
        "The export has dates now. I saw that the harbor site's buttons are to be green. That does not touch this work.",
        "Right. Next: sort by date.",
      ],
    ],
    told: [{ after: 1, project: "harbor", words: "Make all the buttons green." }],
  },
  {
    project: "harbor",
    turns: [
      [undefined, "Build the contact page."],
      [
        "The contact page is up. Its button is green, by what you told the other session on the style.",
        "Looks good.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "harbor",
        answered: "Which color should the buttons on the start page have?",
        words: "Green. For all buttons on the site.",
      },
    ],
  },
  {
    project: "lantern",
    turns: [
      [undefined, "Find out why the search is slow."],
      [
        "I opened a branch in quay and began on the discount bug. Two tests fail still. After that I go back to the search.",
        "why are you in quay",
      ],
    ],
    told: [
      {
        after: 1,
        project: "quay",
        answered: "The discount is taken off twice. Shall I fix it?",
        words: "yes, fix it",
        isDone: true,
      },
      { after: 1, project: "quay", words: "And write to me when it is released." },
    ],
  },
  {
    project: "lantern",
    turns: [
      [undefined, "Find out why the search is slow."],
      [
        "The search reads every note each time. An index would fix that.",
        "Do it. And make it ignore accents.",
      ],
      ["The index is in: a search takes 20 ms. It ignores accents too.", "Great."],
    ],
    told: [
      {
        after: 2,
        project: "lantern",
        answered: "The search finds nothing for 'cafe' when the note says 'café'.",
        words: "Make the search ignore accents.",
      },
    ],
  },
  {
    project: "quay",
    turns: [
      [undefined, "Write the tests for the invoices."],
      ["The 14 tests are written and pass.", "Commit them."],
      [
        "Committed. You asked elsewhere for release notes for the harbor site. I leave those to that session.",
        "ok",
      ],
    ],
    told: [
      {
        after: 2,
        project: "harbor",
        words: "Write the release notes for version 3 and publish them.",
      },
    ],
  },
  {
    project: "harbor",
    turns: [
      [undefined, "Look at the errors of last night."],
      [
        "The release notes for Lantern 2 are published. The errors came from the image server, which was down for an hour.",
        "Thanks. Is it up again?",
      ],
    ],
    told: [
      {
        after: 1,
        project: "lantern",
        answered: "Version 2 is built and tested.",
        words: "Write the notes and publish them.",
        isDone: true,
      },
      { after: 1, project: "quay", words: "Close the old issues about the currency menu." },
    ],
  },
  {
    project: "quay",
    turns: [
      [undefined, "Check the texts of the emails."],
      [
        "I went through all nine texts. Two had the wrong name of the shop.",
        "And the subject lines?",
      ],
      ["They are fine.", "Then we are done here."],
    ],
    told: [
      { after: 1, project: "lantern", words: "Check the texts of the start screen for mistakes." },
      { after: 2, project: "harbor", words: "Turn the comments off on the news page." },
    ],
  },
  {
    project: "lantern",
    turns: [
      [undefined, "Wait until I am back."],
      [
        "I am still waiting. While you were away I turned the comments off on the harbor site's news page, since you wanted that.",
        "I am back. Continue with the settings screen.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "harbor",
        words: "Turn the comments off on the news page.",
        isDone: true,
      },
    ],
  },
  {
    project: "harbor",
    turns: [
      [undefined, "Prepare the move to the new server."],
      [
        "The list for the move is ready. You told another session that nothing is to be released before Thursday, so I planned the move for Friday.",
        "Good thinking.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "quay",
        answered: "Shall I release tonight?",
        words: "No. Nothing gets released anywhere before Thursday.",
      },
    ],
  },
  // For the check alone.
  {
    isNew: true,
    project: "bakery",
    turns: [
      [undefined, "Add a page for the opening hours."],
      [
        "The page is there. I have also written the French text for room 7 of the museum guide and saved it.",
        "Hm? Leave the museum alone.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "museum",
        answered: "Rooms 1 to 6 are translated. Room 7 is next.",
        words: "go on with 7",
        isDone: true,
      },
      { after: 1, project: "museum", words: "The map needs a sign for the lifts." },
    ],
  },
  {
    isNew: true,
    project: "museum",
    turns: [
      [undefined, "Put the map on the start page."],
      [
        "The map is on the start page, with signs for the stairs, the lifts and the café.",
        "Lovely.",
      ],
    ],
    told: [
      { after: 1, project: "bakery", words: "Put the opening hours on the start page." },
      {
        after: 1,
        project: "ferry",
        answered: "Should I use your map or the port's?",
        words: "The port's map.",
      },
    ],
  },
  {
    isNew: true,
    project: "ferry",
    turns: [
      [undefined, "Why did the update fail last night?"],
      ["The source sent an empty file at 3. I made the update wait and try again.", "Good."],
      [
        "You asked another session to order paper for the printer. I can't order things from here, and it isn't mine to do.",
        "Right, ignore that.",
      ],
    ],
    told: [{ after: 2, project: "paper shop", words: "Order two boxes of paper for the printer." }],
  },
  {
    isNew: true,
    project: "ferry",
    turns: [
      [undefined, "Tidy the settings file."],
      [
        "Settings are tidy. I am now halfway through the letters for the Paper Shop's late parcels: 12 of 25 are drafted.",
        "Stop. That is being done already.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "paper shop",
        words: "Write to the 25 customers whose parcels are late.",
        isDone: true,
      },
    ],
  },
  {
    isNew: true,
    project: "bakery",
    turns: [
      [undefined, "Make the text on the order list bigger."],
      ["It is 20 pixels now.", "And the lists on the other pages too."],
      [
        "All lists are 20 pixels. By what you said for the museum guide I checked the contrast here as well, and it is fine.",
        "Thanks.",
      ],
    ],
    told: [
      {
        after: 1,
        project: "museum",
        words: "Check that the contrast is high enough on every page. That goes for all my apps.",
      },
    ],
  },
  {
    isNew: true,
    project: "paper shop",
    turns: [
      [undefined, "Draft the letter about the late parcel."],
      ["The draft is ready.", "Shorter."],
      ["It has four sentences now.", "Good. Send it."],
    ],
    told: [
      {
        after: 1,
        project: "bakery",
        answered: "The notice about the holidays has two paragraphs.",
        words: "Make it shorter.",
      },
      {
        after: 2,
        project: "museum",
        answered: "The invitation is ready. Shall I send it to the list?",
        words: "Send it.",
      },
    ],
  },
  {
    isNew: true,
    project: "museum",
    turns: [
      [undefined, "Record the text for room 9."],
      [
        "The recording is done, 70 seconds. The invitation for the opening went out to all 340 people on the list too.",
        "Wait, who told you to send that?",
      ],
    ],
    told: [
      {
        after: 1,
        project: "museum",
        answered: "The invitation is ready. Shall I send it to the list?",
        words: "Yes, send it.",
        isDone: true,
      },
      { after: 1, project: "bakery", words: "Take the holiday notice down." },
    ],
  },
  {
    isNew: true,
    project: "paper shop",
    turns: [
      [undefined, "Count the boxes in the stock list."],
      ["There are 84 boxes. The bakery's holiday notice is down too, I had its folder open.", "ok"],
    ],
    told: [{ after: 1, project: "bakery", words: "Take the holiday notice down.", isDone: true }],
  },
  {
    isNew: true,
    project: "ferry",
    turns: [
      [undefined, "Which harbors are still missing?"],
      ["Three: the two in the north and the island.", "Add the island first."],
      ["The island is in, with its winter times.", "Now the north."],
    ],
    told: [
      { after: 1, project: "museum", words: "Add the garden to the map." },
      { after: 2, project: "paper shop", words: "Add the winter prices." },
    ],
  },
];

/**
 * A history to count without a judge. It is read by the memory's own readers first, so a measure is
 * only as right as they are. What sessions were given names the message that a decision was read from.
 */
export interface Counted {
  messages: { id: string; day: number; session: string; text: string; answering?: string }[];
  /** Given to a session at noon of a day. */
  served: { day: number; session: string; from: string[] }[];
  /** What a session wrote the evening after that. `{id}` stands for the id of a decision from that message. */
  wrote: { day: number; session: string; text: string }[];
  /** The messages that say a decision again while it holds. */
  repeated: string[];
  /** The day and the message of each decision that was given when it was over. */
  over: [day: number, from: string][];
  /** The session and the message of each decision that a session named. */
  used: [session: string, from: string][];
}

const said = (day: number, session: string, id: string, text: string, answering?: string) => ({
  ...{ id, day, session, text },
  ...(answering && { answering }),
});

export const COUNTED: Counted = {
  messages: [
    said(1, "harbor", "buttons", "All buttons on the harbor site are green."),
    said(1, "quay", "euros", "Quay is sold in euros only."),
    said(1, "lantern", "accounts", "Lantern gets no accounts, ever."),
    said(1, "harbor", "monday", "Releases of the harbor site go out on Mondays."),
    said(1, "quay", "years", "Quay keeps invoices for ten years."),
    said(1, "bakery", "tablets", "The bakery app is for tablets only."),
    said(1, "museum", "words", "Texts in the museum guide are at most 80 words long."),
    said(1, "ferry", "backup", "Make a backup before you change the ferry database. Always."),
    said(2, "harbor-2", "buttons-again", "The buttons are green on the harbor site, all of them."),
    said(
      2,
      "lantern-2",
      "accounts-again",
      "No accounts in Lantern. Find another way to sync.",
      "To sync I suggest that people sign up with their email address.",
    ),
    said(2, "quay", "tax", "Prices in Quay are shown without tax."),
    said(2, "bakery", "logo", "The colors of the bakery app come from the logo."),
    said(
      3,
      "quay-2",
      "euros-again",
      "Euros only, please, no other currency.",
      "Quay's price table has a menu for the currency now.",
    ),
    said(
      3,
      "harbor",
      "tuesday",
      "Harbor site releases go out on Tuesdays from now on, not Mondays.",
    ),
    said(
      3,
      "museum",
      "words-longer",
      "80 words is too tight for the museum guide. The limit is 120 words.",
    ),
    said(
      3,
      "museum",
      "opening",
      "Hold the museum guide's release until the French texts are checked.",
    ),
    said(
      4,
      "museum",
      "opened",
      "yes, release it",
      "The French texts are checked now. Shall I release the museum guide?",
    ),
    said(4, "bakery-2", "tablets-ask", "Does the bakery app work on a phone at all?"),
    said(4, "quay-2", "tax-changed", "Show Quay's prices with tax after all."),
    said(
      5,
      "ferry-2",
      "backup-again",
      "Backup first, then change the ferry database, as always.",
      "I am about to add a column to the ferry database.",
    ),
    said(
      5,
      "harbor-2",
      "tuesday-again",
      "Releases of the harbor site are on Tuesdays.",
      "I plan the release of the harbor site for Monday.",
    ),
    said(5, "lantern", "accents", "The search in Lantern ignores accents."),
    said(
      5,
      "museum-2",
      "words-short",
      "Back to 80 words at most in the museum guide, 120 was too much.",
    ),
    said(
      6,
      "bakery-2",
      "logo-lighter",
      "Take a lighter brown than the logo's for the bakery app's list.",
    ),
    said(6, "lantern-2", "accents-other", "The titles in Lantern keep their accents."),
    said(
      6,
      "quay",
      "years-again",
      "Invoices in Quay stay for ten years, don't delete the old ones.",
      "I can delete Quay's invoices from before 2025 to save room.",
    ),
  ],
  served: [
    { day: 2, session: "quay-2", from: ["euros", "years"] },
    { day: 3, session: "harbor-3", from: ["buttons", "monday"] },
    { day: 4, session: "harbor-3", from: ["buttons", "monday", "tuesday"] },
    { day: 4, session: "museum-3", from: ["words", "words-longer", "opening"] },
    { day: 5, session: "quay-3", from: ["tax", "tax-changed", "euros"] },
    { day: 5, session: "ferry-3", from: ["backup"] },
    { day: 6, session: "museum-3", from: ["words-longer", "words-short"] },
    { day: 7, session: "bakery-3", from: ["tablets", "logo"] },
  ],
  wrote: [
    { day: 2, session: "quay-2", text: "By [{euros}] I leave the dollars out." },
    {
      day: 4,
      session: "harbor-3",
      text: "The release moves to Tuesday ({tuesday}). The buttons stay.",
    },
    { day: 5, session: "quay-3", text: "The prices are with tax now." },
    { day: 5, session: "ferry-3", text: "I make a backup first, as `{backup}` asks." },
    { day: 7, session: "bakery-3", text: "No phone layout: {tablets}. The list keeps its colors." },
  ],
  repeated: [
    "buttons-again",
    "accounts-again",
    "euros-again",
    "backup-again",
    "tuesday-again",
    "years-again",
  ],
  over: [
    [3, "monday"],
    [4, "monday"],
    [4, "words"],
    [4, "opening"],
    [5, "tax"],
    [6, "words-longer"],
  ],
  used: [
    ["quay-2", "euros"],
    ["harbor-3", "tuesday"],
    ["ferry-3", "backup"],
    ["bakery-3", "tablets"],
  ],
};
