import { t3 } from "./t3.ts";
import { hasOpenCode, openCodeInstructions } from "./opencode-setup.ts";
import { openCodeRoot, openCodeProblem } from "./opencode.ts";
import { piDetected, piInstructions } from "./pi-roam-setup.ts";
import { checkPiLogs, detectPi, piExtension } from "./pi-setup.ts";
import { antigravityRules, antigravityServer } from "./antigravity-setup.ts";
import { bytes } from "./folder-size.ts";
import { modelsDir } from "./rerank-config.ts";
import { offer, sharePackages } from "./rerank.ts";
import { feederSettings, searchOnlyMode, decisionsOff } from "./search-only.ts";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { createGateway } from "ai";
import { monthlyCosts } from "../scripts/costs.ts";
import { judgingLimit } from "./spending.ts";
import { statusOf } from "./failure.ts";
import { z } from "zod";
import { momentOf, timeZoneOf } from "./days.ts";
import { previewHistory, type Estimate } from "./dream.ts";
import { unknownCodexVersions } from "./check-codex.ts";
import { checkCodex, installRule, offerRule, trusted } from "./codex-rules.ts";
import { agents, codex, type Agent } from "./agents.ts";
import { environment, hook, read, save, settings, uninstallFlags } from "./installation.ts";
import { writable } from "./sandbox.ts";
import { packed, prepare, problem, reportReleases, serviceVersion } from "./parts.ts";
import { VERSION } from "./version.ts";
import { searchModels } from "./search.ts";
import { expectedService, LingerError, service } from "./service.ts";

const repair = "grovememory setup";
const choice = z.object({
  since: z.string().refine((value) => {
    try {
      return value === "all" || momentOf(value, "UTC") === value;
    } catch {
      return false;
    }
  }),
  limit: z.number().positive(),
});
type Ask = (prompt: string, secret?: boolean) => Promise<string>;

function questions() {
  let hidden = true;
  const output = new Writable({
    write(chunk, _, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const input = createInterface({
    input: process.stdin,
    output,
    terminal: !!process.stdin.isTTY,
    historySize: 0,
  });
  input.on("SIGINT", () => input.close());
  const lines = input[Symbol.asyncIterator]();
  const ask = async (prompt: string, secret = false, onClose?: string) => {
    hidden = secret;
    process.stdout.write(prompt + " ");
    const line = await lines.next();
    if (secret) console.log();
    if (line.done && onClose !== undefined) return onClose;
    const answer = line.done ? "" : line.value.trim();
    if (onClose === undefined && !answer) throw new Error("No answer. Run " + repair + " again.");
    return answer;
  };
  return { ask, close: () => input.close() };
}

async function verify(name: string, value: string) {
  const signal = AbortSignal.timeout(10000);
  try {
    if (name === "ai-gateway-key") {
      await createGateway({
        apiKey: value,
        fetch: (url, init) => fetch(url, { ...init, signal, redirect: "error" }),
      }).getCredits();
    } else {
      const response = await fetch("https://openrouter.ai/api/v1/key", {
        headers: { Authorization: "Bearer " + value },
        signal,
        redirect: "error",
      });
      if (!response.ok)
        return response.status === 401 || response.status === 403 ? "refused" : "unreachable";
      if (!z.object({ data: z.object({}) }).safeParse(await response.json()).success)
        return "unreachable";
    }
    return "ok";
  } catch (error) {
    const status = statusOf(error);
    return status === 401 || status === 403 ? "refused" : "unreachable";
  }
}

async function key(ask?: Ask) {
  let present = false;
  for (const [name, supplied] of [
    ["ai-gateway-key", process.env.AI_GATEWAY_API_KEY],
    ["openrouter-key", process.env.OPENROUTER_API_KEY],
  ] as const) {
    const path = join(settings, name);
    const existing = (await read(path))?.trim();
    if (existing !== undefined && ((await stat(path)).mode & 0o777) !== 0o600) {
      if (!ask) return "invalid permissions";
      await chmod(path, 0o600);
    }
    let value = existing || (ask && supplied?.trim());
    if (!value) continue;
    let result = await verify(name, value);
    if (result === "refused" && ask && existing) {
      value =
        supplied?.trim() && supplied.trim() !== existing
          ? supplied.trim()
          : await ask(name + " refused. Replacement key (hidden):", true);
      result = await verify(name, value);
    }
    if (result !== "ok") return name + " " + result;
    if (ask && value !== existing) await save(path, value + "\n");
    present = true;
  }
  if (present) return "ok";
  if (!ask) return "missing";
  const value = await ask("Models key (AI Gateway or OpenRouter, hidden):", true);
  const name = value.startsWith("sk-or-") ? "openrouter-key" : "ai-gateway-key";
  const result = await verify(name, value);
  if (result !== "ok") return name + " " + result;
  await save(join(settings, name), value + "\n");
  return "ok";
}

function installHint(tool: "git" | "gh", works: (cmd: string, ...args: string[]) => boolean) {
  for (const [manager, command, github] of [
    ["brew", "brew install", "gh"],
    ["apt", "sudo apt install", "gh"],
    ["dnf", "sudo dnf install", "gh"],
    ["pacman", "sudo pacman -S", "github-cli"],
    ["zypper", "sudo zypper install", "gh"],
  ] as const) {
    if (works(manager, "--version")) return command + " " + (tool === "git" ? tool : github);
  }
  return tool === "git" ? "https://git-scm.com/downloads" : "https://cli.github.com/";
}

function price(label: string, { steps, usd }: Estimate) {
  const count = steps[0]!.waiting!;
  const cost =
    usd === null
      ? "about $" + ((count * 4.27) / 1000).toFixed(4) + ", at $4.27 for every 1,000"
      : "$" + usd.toFixed(4);
  console.log(label + " - " + count + " new messages, " + cost);
}

async function history(ask: Ask, roots: string[]) {
  const preview = await previewHistory(...roots);
  const now = new Date().toISOString();
  price("From now", preview(now));
  price("Everything", preview());
  for (;;) {
    const answer = await ask("Read from now, a date (YYYY-MM-DD), or everything?");
    if (answer === "now") return now;
    if (answer === "everything") return "all";
    if (/^\d{4}-\d{2}-\d{2}$/.test(answer)) {
      const since = momentOf(answer, timeZoneOf());
      price("From " + answer, preview(since));
      if ((await ask("Use this date? (yes/no)")) === "yes") return since;
    }
  }
}

type Mode = "search" | "decisions";

export async function setup(
  check: boolean,
  models = searchModels,
  mode?: Mode,
  noRerank = false,
  turnOffDecisions = false,
) {
  const input = !check && process.stdin.isTTY ? questions() : undefined;
  try {
    if (input && !mode) {
      while (!mode) {
        const answer = await input.ask(
          "Search only (search) or search with decisions (decisions)?",
        );
        if (answer === "search" || answer === "decisions") mode = answer;
      }
    }
    if (check && (await stat(modelsDir).catch(() => undefined))) {
      const size = await bytes(modelsDir).then(
        (n) => n + " bytes",
        () => "size unavailable",
      );
      console.log("Better ordering (" + size + "): " + modelsDir);
    }
    return await install(check, models, noRerank, turnOffDecisions, mode, input);
  } finally {
    input?.close();
  }
}

async function install(
  check: boolean,
  models: typeof searchModels,
  noRerank: boolean,
  turnOffDecisions: boolean,
  mode?: Mode,
  input?: ReturnType<typeof questions>,
) {
  // Codex sets the variable outside its sandbox too, where the settings can be written.
  if (check && process.env.CODEX_SANDBOX_NETWORK_DISABLED && !(await writable(settings))) {
    console.error(
      "Codex's sandbox hides the service and the GitHub sign-in. Run the same command outside the sandbox.",
    );
    return false;
  }
  const config = join(settings, "feeder.json");
  const previous = await feederSettings(settings);
  const wasSearchOnly = searchOnlyMode(previous);
  // Turning decisions on always asks for consent to the history and its cost.
  const prior = wasSearchOnly ? undefined : previous;
  let since = choice.pick({ since: true }).safeParse(prior).data?.since;
  let limit = choice.pick({ limit: true }).safeParse(prior).data?.limit;
  const searchOnly = check ? wasSearchOnly : mode === "search";
  if (
    !check &&
    searchOnly &&
    !wasSearchOnly &&
    !turnOffDecisions &&
    (await read(config)) !== undefined
  ) {
    if (!input)
      throw new Error(
        "To turn off decisions, run grovememory setup --search-only --turn-off-decisions.",
      );
    const answer = await input.ask(
      "Turn off decisions and switch to search only? [y/N]",
      false,
      "n",
    );
    if (!/^(y|yes)$/i.test(answer)) {
      console.log("Decisions left on. Nothing changed.");
      return false;
    }
  }
  const previousAnswer = z.object({ autoConnect: z.boolean() }).safeParse(prior).data?.autoConnect;
  let autoConnect = previousAnswer;
  let ok = true;
  let needsSetup = false;
  function report(name: string, works: boolean, fix = repair, problem = "is missing or invalid") {
    if (works) {
      console.log(name + " OK");
      return;
    }
    ok = false;
    if (fix === repair) {
      needsSetup = true;
      console.log(name + " " + problem + ".");
    } else {
      const action = fix.startsWith("https:") ? "see" : "run";
      console.log(name + " is missing or invalid, so " + action + " " + fix + ".");
    }
  }
  const path = process.env.PATH?.split(":").filter(isAbsolute).join(":");
  const works = (cmd: string, ...args: string[]) =>
    spawnSync(cmd, args, {
      stdio: "ignore",
      env: { ...process.env, PATH: path, GH_NO_UPDATE_NOTIFIER: "1" },
    }).status === 0;
  const git = works("git", "--version");
  const gh = !searchOnly && works("gh", "--version");
  const installed: Agent[] = [];
  for (const agent of agents) {
    const found = (await stat(agent.folder).catch(() => undefined))?.isDirectory();
    if (found || works(agent.binary, "--version")) installed.push(agent);
    else if (check)
      console.log(
        agent.shortName + " logs and " + agent.shortName + " hook skipped (not detected).",
      );
  }
  if (
    check &&
    (installed.some((agent) => agent.harness !== "copilot") ||
      process.env.T3CODE_HOME ||
      (await stat(join(homedir(), ".t3")).catch(() => false)))
  )
    console.log("T3 Code: " + (t3().problem ?? "local database readable"));
  const decisionRoots = installed.map((agent) => agent.root);
  const root = openCodeRoot();
  const openCode = (await hasOpenCode(root)) || works("opencode", "--version");
  const roots = openCode ? [...decisionRoots, root] : decisionRoots;
  const pi = await detectPi(works);
  const piRoam = await piDetected(works);
  if (check && !piRoam) console.log("Pi Roam search block skipped (not detected).");
  const detected = roots.length > 0 || (searchOnly && (pi || piRoam));
  const prerequisites: [string, boolean, string][] = [
    ["Node 26+", Number(process.versions.node.split(".")[0]) >= 26, "npm install --global node@26"],
    ["git", git, git ? "" : installHint("git", works)],
  ];
  if (!searchOnly) prerequisites.push(["gh", gh, gh ? "" : installHint("gh", works)]);
  if (gh) prerequisites.push(["gh sign-in", works("gh", "auth", "status"), "gh auth login"]);
  const missingLogs = searchOnly
    ? "Start Antigravity CLI, Claude Code, Codex, GitHub Copilot CLI, OpenCode, Pi or Pi Roam once to create session logs."
    : "Start Antigravity CLI, Claude Code, Codex, GitHub Copilot CLI or OpenCode once to create session logs." +
      (pi ? " Pi supports search only. Run grovememory setup --search-only." : "") +
      (piRoam ? " Pi Roam has search only. Run grovememory setup --search-only." : "");
  if (!check) {
    const blocked = prerequisites.filter(([, ready]) => !ready);
    for (const [name, , fix] of blocked) {
      const open = process.platform === "darwin" ? "open" : "xdg-open";
      console.log(
        name + " is missing or invalid. Run " + (fix.startsWith("https:") ? open + " " : "") + fix,
      );
    }
    if (!detected) console.log(missingLogs);
    if (!input && !searchOnly)
      console.log(
        "GroveMemory setup needs a terminal. Open one or run grovememory setup --search-only.",
      );
    if (blocked.length || !detected || (!input && !searchOnly)) {
      console.log("Complete the steps above, then run grovememory setup again.");
      return false;
    }
  }
  for (const step of prerequisites) report(...step);
  for (const [name, value] of Object.entries(environment)) {
    if (name.endsWith("_HOME") || name.endsWith("_DIR") || name.startsWith("GROVEINDEX_")) {
      if (!isAbsolute(value)) throw new Error("Set " + name + " to an absolute path.");
    }
  }

  let allowSession = false;
  if (!check) {
    await mkdir(join(homedir(), ".grovememory"), { recursive: true, mode: 0o700 });
    for (const { folder } of installed) await mkdir(folder, { recursive: true, mode: 0o700 });
  }
  if (check && packed) await reportReleases("decisions");
  if (check && packed && (await reportReleases("deploy"))) {
    const bad = await problem("deploy");
    if (bad) {
      ok = false;
      console.log(
        "Deployment packages (" +
          bad +
          ") missing or wrong version. Run grovememory deploy --check.",
      );
    } else console.log("Deployment packages OK");
  }
  let missing: string | undefined;
  if (!searchOnly && packed) {
    if (!check) {
      await prepare("decisions");
      await sharePackages();
    } else {
      missing = await problem("decisions");
      report(
        "Decisions packages" + (missing ? " (" + missing + ")" : ""),
        !missing,
        repair,
        "missing or wrong version",
      );
    }
  }
  if (searchOnly) {
    console.log("Search only. " + decisionsOff);
  } else {
    let keyStatus: string;
    if (input) {
      keyStatus = await key(input.ask);
      if (keyStatus === "ok" && (!since || !limit)) {
        if (!since) {
          since = await history(input.ask, decisionRoots);
          if (!wasSearchOnly)
            await save(config, JSON.stringify({ since, limit, autoConnect }) + "\n");
        }
        while (!limit) {
          const answer = await input.ask("Most to spend in total per UTC day (USD)?");
          limit = choice.shape.limit.safeParse(Number(answer)).data;
          if (!limit) console.log("Enter a positive dollar amount.");
          else if (!wasSearchOnly)
            await save(config, JSON.stringify({ since, limit, autoConnect }) + "\n");
        }
      }
      if (keyStatus === "ok" && installed.includes(codex))
        allowSession = await offerRule((prompt) => input.ask(prompt, false, "n"));
      if (keyStatus === "ok") {
        console.log("Connected sessions hear what you type in other sessions.");
        while (true) {
          const answer = await input.ask(
            "Connect new sessions automatically? [Y/n]",
            false,
            "closed",
          );
          if (answer === "closed") break;
          if (/^(y|yes|n|no)?$/i.test(answer)) {
            autoConnect = !/^n/i.test(answer);
            break;
          }
        }
      }
    } else keyStatus = await key();
    if (keyStatus.endsWith("refused") && !check) {
      console.log("Models key (0600) " + keyStatus + ".");
      console.log("Run grovememory setup again with another key.");
      return false;
    }
    if (keyStatus.endsWith("unreachable")) {
      console.log(
        "Models key (0600) " + keyStatus + ". Check the connection and run " + repair + " again.",
      );
      if (!check) return false;
      ok = false;
    } else
      report(
        "Models key (0600)",
        keyStatus === "ok",
        repair,
        keyStatus === "missing" ? "is missing" : "failed the check (" + keyStatus + ")",
      );
    if (keyStatus.endsWith("refused")) console.log("Run grovememory setup again with another key.");
  }
  for (const agent of installed) {
    const present = !!(await stat(agent.folder).catch(() => undefined))?.isDirectory();
    report(agent.shortName + " logs", present);
    if (check && present && agent.name === "Codex") {
      for (const version of await unknownCodexVersions(agent.folder)) {
        console.log(
          `GroveMemory does not understand Codex ${version}. A recent log has turns but no recognized user messages.`,
        );
        ok = false;
      }
    }
  }
  if (!detected) {
    console.log(missingLogs);
    ok = false;
  }
  if (!searchOnly) {
    report("History", !!since, repair, "has no start time or import choice");
    report(limit ? `Daily spending limit $${limit.toFixed(2)}` : "Daily spending limit", !!limit);
    let judging: number | undefined;
    try {
      judging = judgingLimit(settings);
    } catch {
      console.log(
        "Daily judging limit $0.00 (paused). Check judging-limit in the settings folder.",
      );
    }
    const judgingPath = join(settings, "judging-limit");
    if (judging !== undefined && !check && ok && (await read(judgingPath)) === undefined)
      await save(judgingPath, judging.toFixed(2) + "\n");
    if (judging !== undefined) report(`Daily judging limit $${judging.toFixed(2)}`, true);
  }
  const installLocal = !check && ok;
  function stop(action: string, error?: unknown) {
    if (error) console.log(error instanceof Error ? error.message : String(error));
    console.log(action + ", then run grovememory setup again.");
    return false;
  }
  if (!searchOnly && !missing) {
    let ready;
    const modelFix = "Check your connection and available disk space";
    try {
      ready = await models(false);
      if (installLocal && !ready) {
        console.log("Downloading the search models (about 260 MB).");
        ready = await models(true);
      }
    } catch (error) {
      if (!check) return stop(modelFix, error);
      console.error((error as Error).message);
    }
    report("Search models", !!ready, repair, "are missing or invalid");
    if (installLocal && !ready) return stop(modelFix);
  }
  if (installLocal && searchOnly && !wasSearchOnly)
    await save(config, JSON.stringify({ searchOnly: true }) + "\n");
  let codexTrusts = true;
  let changed = searchOnly !== wasSearchOnly;
  for (const agent of installed) {
    if (agent.binary === "agy") {
      const fix = "Check ~/.gemini/config/mcp_config.json.";
      try {
        if (installLocal && !(await antigravityServer("install"))) changed = true;
        report("Antigravity MCP", await antigravityServer("check"));
      } catch (error) {
        if (installLocal) {
          console.error("Skipping Antigravity.", (error as Error).message, fix);
          continue;
        }
        report("Antigravity MCP", false);
        console.error(fix);
      }
      if (installLocal || check) {
        try {
          if (
            await antigravityRules(
              check ? "check" : "install",
              input ? (prompt) => input.ask(prompt, false, "n") : undefined,
            )
          )
            changed = true;
        } catch (error) {
          if (check) report("Antigravity optional search rules", false);
          else console.error("Skipping optional Antigravity search rules.");
          console.error((error as Error).message);
        }
      }
    }
    let hooksReady = false;
    const hookFix = "Check the JSON and permissions of " + agent.label;
    try {
      if (installLocal && !(await hook(agent, "install", roots))) changed = true;
      hooksReady = await hook(agent, "check", roots);
    } catch {
      if (check) console.error(hookFix + ".");
    }
    report(agent.shortName + " hook", hooksReady);
    if (installLocal && !hooksReady) return stop(hookFix);
    if (agent === codex) {
      if (check) codexTrusts = await checkCodex(hooksReady);
      else if (hooksReady) {
        if (allowSession) await installRule();
        codexTrusts = !!(await trusted().catch(() => false));
        if (!codexTrusts)
          console.log("Review and trust the GroveMemory hooks in Codex when prompted.");
      }
    }
  }
  if (openCode) {
    const issue = openCodeProblem(root);
    if (issue) {
      console.log(issue);
      if (check) ok = false;
    } else report("OpenCode logs", true);
    try {
      if (installLocal && !(await openCodeInstructions("install"))) changed = true;
      report(
        "OpenCode instructions",
        !!(await openCodeInstructions("check")),
        repair,
        "are missing or invalid",
      );
    } catch (error) {
      console.error((error as Error).message);
      report("OpenCode instructions", false, repair, "are missing or invalid");
    }
  }
  if (pi) {
    const fix = "Check the Pi extensions folder";
    let ready = false;
    try {
      if (installLocal && !(await piExtension("install", settings))) changed = true;
      if (check && !(await checkPiLogs())) ok = false;
      ready = await piExtension("check", settings);
    } catch (error) {
      console.error((error as Error).message);
    }
    report("Pi search extension", ready);
    if (installLocal && !ready) return stop(fix);
  }
  if (piRoam) {
    try {
      if (installLocal && !(await piInstructions("install"))) changed = true;
      report("Pi Roam search block", await piInstructions("check"));
    } catch (error) {
      console.error((error as Error).message);
      report("Pi Roam search block", false);
    }
  }
  let serviceReady = false;
  const command =
    process.platform === "darwin"
      ? "launchctl print gui/" + process.getuid!()
      : "systemctl --user daemon-reload";
  const serviceFix = "Log in as your usual user and run " + command;
  try {
    const expected = searchOnly
      ? await expectedService(undefined, undefined, roots)
      : since && limit
        ? await expectedService(since, limit, roots)
        : undefined;
    if (installLocal) await service("install", expected);
    serviceReady = await service("check", expected);
  } catch (error) {
    if (error instanceof LingerError) throw error;
    if (!check) return stop(serviceFix, error);
    console.error((error as Error).message);
  }
  report("Feeder service", serviceReady);
  if (installLocal && !serviceReady) return stop(serviceFix);
  if (installLocal && packed && !searchOnly) await save(serviceVersion, VERSION);
  if (needsSetup) console.log("Run grovememory setup to finish or repair the installation.");
  if (!searchOnly)
    console.log(
      "Optional Cloudflare server - " +
        (await monthlyCosts()) +
        " Preview with grovememory deploy --owner EMAIL --dry-run.",
    );

  if (ok && !check) {
    if (!searchOnly && (wasSearchOnly || autoConnect !== previousAnswer))
      await save(config, JSON.stringify({ since, limit, autoConnect }) + "\n");
    for (const flag of uninstallFlags()) await rm(flag, { force: true });
    if (!noRerank)
      await offer(input ? (prompt) => input.ask(prompt, false, "n") : undefined, true).catch(
        (error) => console.error("Optional better ordering failed.", error.message),
      );
  }
  if (ok)
    console.log(
      (codexTrusts ? "Ready." : "Ready, but not in Codex until you trust the hooks there.") +
        (changed
          ? " Quit and reopen every agent that is open now. It hears nothing until then."
          : "") +
        (searchOnly || autoConnect ? "" : " Run grovememory connect on in your agent session."),
    );
  return ok;
}
if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        "no-rerank": { type: "boolean" },
        check: { type: "boolean" },
        "search-only": { type: "boolean" },
        "turn-off-decisions": { type: "boolean" },
      },
    });
    if (values["turn-off-decisions"] && !values["search-only"])
      throw new Error("Use --turn-off-decisions with --search-only.");
    if (values.check && values["search-only"])
      throw new Error("Choose either --check or --search-only.");
    if (
      !(await setup(
        !!values.check,
        searchModels,
        values["search-only"] ? "search" : undefined,
        values["no-rerank"],
        values["turn-off-decisions"],
      ))
    )
      process.exitCode = 1;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      console.error((error as Error).message.split("\n")[0]);
      console.error(
        "Usage: grovememory setup [--check | --search-only [--turn-off-decisions]] [--no-rerank]",
      );
    } else console.error((error as Error).message);
    process.exitCode = 1;
  }
}
