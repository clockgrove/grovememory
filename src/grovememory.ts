#!/usr/bin/env node
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { localRecord, recordPathError } from "./local-settings.ts";
import { packed, prepare, release } from "./parts.ts";
import { VERSION } from "./version.ts";

const commands = {
  before:
    "[--session <id>]... [--from <day>] [--to <day>] [--sample <n>] [--go-on] [--max-usd <dollars>] [--without-terminal] <logs>...   Measure earlier sessions",
  connect: "[on|off [<session>...]]   List or change connected sessions",
  daily: "[<day>]   Summarize one day",
  deploy:
    "--check | --owner <email> [--dry-run] [--subdomain <name>] [--new-keys]   Put the server on Cloudflare with CLOUDFLARE_API_TOKEN",
  dream:
    "[--dry-run] [--limit <n>] [--max-usd <dollars>] [--without-terminal] <logs>...   Read logs once",
  erase:
    "<id> | --history session|project|before|exclude <value>   Erase a message, note or local session history",
  export: "<folder>   Export the record to a new or empty folder",
  feed: "[--since <time> | --all | --search-only] [--max-usd-a-day <dollars>] [--without-terminal] [<logs>...]   Watch session logs",
  holding: "  Prepare the hook's list of decisions",
  hook: "[--without-terminal] [<logs>...]   Handle an agent hook on stdin",
  "index-log": "[--from <time>] [--to <time>]   Read server index logs",
  "past-page": "  Search past sessions in a local browser",
  "redact-again": "<logs>...   Redact the record again",
  reread: "[--apply] [--max-usd <dollars>] <id>...   Reconsider selected messages",
  rerank: "on [--yes] | off [--remove]   Order past_find results on the graphics card",
  service: "status|stop|start|remove   Manage the feeder service",
  session: "<tool> [words] [--flag value] | <tool> <JSON>   Call a tool from a connected session",
  setup:
    "[--check | --search-only [--turn-off-decisions]] [--no-rerank]   Install or check the local memory",
  status: "  Show local search ordering and timing",
  stdio: "  Serve MCP tools over standard input and output",
  "take-down": "  Remove the Cloudflare server",
  uninstall: "[--delete-record]   Remove the feeder service and agent hooks",
  words: "<folder>...   Collect project words to keep during redaction",
};

export async function main([name, ...args]: string[], platform: NodeJS.Platform) {
  const managesService = name === "setup" || name === "service" || name === "uninstall";
  if (name === "--version") {
    console.log(VERSION);
  } else if (!name || name === "--help") {
    console.log("Usage: grovememory <command> [--help]\n");
    for (const [key, usage] of Object.entries(commands)) console.log(`  ${key} ${usage}`);
  } else if (!Object.hasOwn(commands, name)) {
    console.error(
      "Unknown command. Use deploy for Cloudflare or setup for local memory. Run grovememory --help.",
    );
    process.exitCode = 1;
  } else if (name === "session" ? args[0] === "--help" : args.includes("--help")) {
    console.log(`Usage: grovememory ${name} ${commands[name as keyof typeof commands]}`);
  } else if (platform === "win32" && managesService) {
    console.error("Windows is not supported yet.");
    process.exitCode = 1;
  } else {
    const home = join(homedir(), ".grovememory");
    const env = process.env;
    if (name === "setup" && Number(process.versions.node.split(".")[0]) < 26) {
      console.error(
        "Node 26 or later required. Run npm install --global node@26, then run grovememory setup again.",
      );
      process.exit(1);
    }
    if (!managesService && name !== "session" && name !== "connect")
      await mkdir(home, { recursive: true, mode: 0o700 });
    env.GROVEMEMORY_CLI = "1";
    env.GROVEMEMORY_CONFIG_DIR ??= join(home, "settings");
    // An agent that was open during the uninstall keeps its hooks until it ends.
    if (name === "hook" && existsSync(join(env.GROVEMEMORY_CONFIG_DIR, "uninstalled"))) return;
    env.GROVEMEMORY_USAGE_DIR ??= join(home, "usage");
    env.GROVEMEMORY_BRIEF_DIR ??= join(home, "briefs");
    env.GROVEINDEX_STATE ??= home;
    env.GROVEMEMORY_CACHE_DIR ??= join(home, "cache");
    if (name === "session") {
      const { runSession } = await import("./session.ts");
      await runSession(args, home);
    } else if (name === "connect") {
      const { runConnect } = await import("./connect.ts");
      await runConnect(args);
    } else {
      if (name === "past-page") {
        const { record } = await localRecord(env.GROVEMEMORY_CONFIG_DIR, home);
        if (!record) {
          console.error(recordPathError);
          process.exitCode = 1;
          return;
        }
        env.GROVEMEMORY_DIR = record;
      } else env.GROVEMEMORY_DIR ??= join(home, "record");
      env.GROVEMEMORY_INDEX_DIR ??= join(home, "index");
      if (name === "hook" || name === "holding")
        await mkdir(env.GROVEMEMORY_DIR, { recursive: true, mode: 0o700 });
      const directory = ["deploy", "index-log", "take-down"].includes(name) ? "../scripts" : ".";
      let base = import.meta.dirname;
      if (packed && directory === "../scripts") {
        try {
          await prepare("deploy");
        } catch (error) {
          console.error((error as Error).message);
          process.exitCode = 1;
          return;
        }
        base = join(release("deploy"), "dist/src");
      }
      const file = join(base, directory, name + extname(import.meta.filename));
      // Preserve the feeder PID and signal handling on Unix.
      if (platform !== "win32" && process.execve)
        process.execve(process.execPath, [process.execPath, file, ...args], env);
      const child = spawn(process.execPath, [file, ...args], { stdio: "inherit" });
      for (const signal of ["SIGINT", "SIGTERM"] as const)
        process.on(signal, () => child.kill(signal));
      const [status, signal] = await once(child, "exit");
      process.exitCode = status ?? (signal === "SIGINT" ? 130 : 143);
    }
  }
}

if (import.meta.main) await main(process.argv.slice(2), process.platform);
