import { Id } from "./items.ts";

/** Show only our own words, including for an older or unfamiliar failure. */
export function explain(where: string, why: string): { sentence: string; advice: string } {
  const retry = "It usually clears on its own.";
  const settings = "Check the settings and access to the memory folder.";
  const issue = (sentence: string, advice = retry) => ({ sentence, advice });
  if (where?.startsWith("item ") && Id.safeParse(where.slice(5)).success) {
    if (why === "newer")
      return issue(`A newer program wrote ${where}.`, "Restart or update the feeder.");
    if (why === "unreadable")
      return issue(
        `The memory could not read ${where}.`,
        "Check the file or restore it from backup.",
      );
  }
  if (where === "record" && why === "stray file")
    return issue(
      "The record contains stray files.",
      "Check the items folder for backups or conflict copies.",
    );
  if (why === "damaged line")
    return issue(
      "Part of the activity log could not be read.",
      "Check the disk and restore the log from a backup if available.",
    );
  if (why?.startsWith("GitHub, "))
    return issue(
      "The memory could not check for changes on GitHub.",
      why.endsWith("401") || why.endsWith("403") ? "Check access to the repository." : retry,
    );
  if (why === "StepRefused")
    return issue(
      explain(where, "").sentence,
      "The model service refused the first ten questions. The feeder will try this step again in an hour or when it restarts.",
    );
  if (why === "RequestRefused" || why === "NoUsableAnswer")
    return issue("The models gave no usable answer.");
  if (!why?.startsWith("ServerError") && why?.endsWith(", status 402"))
    return issue(
      "The models’ provider refused the request because credit ran out.",
      "Add credit to the provider account.",
    );
  if (!why?.startsWith("ServerError") && why?.endsWith(", status 401"))
    return issue("The models’ provider refused the key.", "Check the model provider’s key.");
  if (why === "KeyAndCreditRefused")
    return issue(
      "One model provider refused the key and another ran out of credit.",
      "Check the keys and add credit.",
    );
  if (where === "server") {
    if (why === "Different")
      return issue(
        "The server and this computer have different records.",
        "Check that this computer is connected to the right server.",
      );
    if (why === "SetupError")
      return issue(
        "This computer could not connect with its server settings.",
        "Check the server address and key.",
      );
    if (why === "ServerError, status 401" || why === "ServerError, status 403")
      return issue("The server refused this computer’s key.", "Check the server key.");
    if (/^ServerError, status 4(?!29)/.test(why))
      return issue(
        "The server refused an update.",
        "Check that the server and this computer use compatible versions.",
      );
    if (why?.startsWith("ServerError")) return issue("The server could not finish an update.");
    if (why === "NoAnswer" || why === "NoConnection")
      return issue("This computer could not reach the server.");
    return issue("This computer could not finish updating the memory with the server.", settings);
  }
  if ((where === "dream" || where === "saving") && why === "SetupError")
    return issue(
      "The memory could not use the models with the current settings.",
      "Check the model keys and available credit.",
    );
  switch (where) {
    case "hook":
      return issue(
        "The memory could not update the session.",
        why === "SetupError" ? settings : retry,
      );
    case "hook_spending":
      return issue(
        "The cost of a session lookup could not be saved.",
        "Check free space and write access to the usage folder.",
      );
    case "saving":
      return issue(
        "The memory could not save new messages.",
        "Check free space and access to the memory folder.",
      );
    case "messages":
      if (why === "SetupError")
        return issue(
          "The memory could not read messages with the current settings.",
          "Check the connection and GitHub login. A temporary limit clears on its own.",
        );
      return issue(
        "The memory could not read or save messages.",
        "Check access to the session logs and free disk space.",
      );
    case "reading":
      return issue(
        "The memory could not process new messages.",
        why === "SetupError" ? settings : retry,
      );
    case "summary":
      return issue(
        "The daily summary could not be saved.",
        "Check free space and write access to the usage folder.",
      );
    case "dream":
      return issue("The memory could not finish processing the record.");
    case "decisions":
      return issue("The memory could not identify decisions in messages.");
    case "evidence":
      return issue("The memory could not check whether a decision still holds.");
    case "events":
      return issue("The memory could not check whether a project changed.");
    case "sessions":
      return issue("The memory could not compare work across sessions.");
    case "corrections":
      return issue("The memory could not check for past corrections.");
    case "what_holds":
      return issue("The server could not list current decisions.", "Ask for the decisions again.");
    case "what_changed":
      return issue("The server could not list recent changes.", "Ask for the changes again.");
    case "statement_history":
      return issue(
        "The server could not find a decision’s history.",
        "Check the decision and try again.",
      );
    case "search_memory":
      return issue("The server could not search the memory.", "Try the search again.");
    case "add_note":
      return issue(
        "The server could not save a note.",
        "Check whether the note was saved before trying again.",
      );
    default:
      return issue("The memory could not finish a task.", why === "SetupError" ? settings : retry);
  }
}
