import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";
import { timeZoneOf } from "./days.ts";
import { readPageFile } from "./page-files.ts";
import { ownerHistory, type OwnerEntry, type OwnerHistory } from "./past-owner.ts";

function escape(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const style = `
main.wrap { max-width: 800px; overflow-wrap:anywhere }
h2 { margin: 24px 0 8px }
small,label { display:block; color:var(--mid); font-size:15px }
small { margin-bottom:6px }
strong { display:block; color:var(--warn); margin-bottom:6px }
input,select,.action { border:1px solid var(--line); border-radius:12px; font:inherit; padding:10px; color:var(--ink); background:var(--card) }
input,select { display:block; width:100%; font-size:16px; margin-top:3px }
.action { color:var(--bg); background:var(--ink); font-weight:600 }
.search { display:flex; gap:8px; margin-top:18px }
.search input { margin:0; font-size:18px }
.filters { display:grid; grid-template-columns: repeat(auto-fit,minmax(min(100%, 164px),1fr)); gap:10px; margin:12px 0 }
.passage,.answer,.follow { display:block; white-space:pre-wrap; line-height:1.45 }
.passage { color:var(--ink) }
.answer,.follow { color:var(--mid); font-size:15px }
.answer { display:flex; flex-direction:column; justify-content:flex-end; max-height:3lh; overflow:hidden; margin-bottom:8px }
.answer.matched { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3 }
.follow { margin-top:8px }
.hit { display:block; width:100%; text-align:left; background:var(--card); box-shadow:var(--shadow); border:1px solid var(--line); border-radius:16px; margin:10px 0; padding:15px; overflow-wrap:anywhere }
button.hit:hover, #selected { border-color:var(--ok) }
`;

function search(form: URLSearchParams, zone: string) {
  const value = (name: string) => escape(form.get(name) ?? "");
  return `<form method="post" autocomplete="off">
    <div class="search"><input type="search" aria-label="Search past sessions" name="query" value="${value("query")}" required placeholder="Search past sessions"><button class="action">Search</button></div>
    <div class="filters">
    <label>Project<input name="project" value="${value("project")}" placeholder="Any project"></label>
    <label>Harness<select name="harness"><option value="">Any harness</option>
    ${["claude-code", "codex", "copilot"].map((name) => `<option${value("harness") === name ? " selected" : ""}>${name}</option>`).join("")}</select></label>
    <label>From<input type="datetime-local" name="from" value="${value("from")}"></label>
    <label>Before<input type="datetime-local" name="to" value="${value("to")}"></label>
    </div><small>Times in ${escape(zone)} · Entries open in a new tab</small></form>`;
}

function render({ notes, lists, session }: OwnerHistory, form: URLSearchParams, zone: string) {
  const passage = (entry: OwnerEntry) =>
    [
      `<small>${escape(entry.header)}</small>`,
      ...entry.marks.map((mark) => `<strong>${escape(mark)}</strong>`),
      entry.answer &&
        `<span class="answer${entry.answerMatched ? " matched" : ""}">${escape(entry.answer)}</span>`,
      `<span class="passage">${escape(entry.text)}</span>`,
      entry.follow && `<span class="follow">${escape(entry.follow)}</span>`,
    ].join("");
  const move = (label: string, n?: number) =>
    n ? `<button class="action" name="entry" value="${n}">${label}</button>` : "";
  let content = "";
  if (session) {
    content = `<form method="post" action="#selected">${move("Earlier entries", session.earlier)}
    ${session.entries.map((entry) => `<article class="hit"${entry.number === session.selected ? ' id="selected"' : ""}>${passage(entry)}</article>`).join("")}
    ${move("Later entries", session.later)}</form>`;
  } else if (lists) {
    content = lists.some((list) => list.entries.length)
      ? `<form method="post" action="#selected" target="_blank" rel="noopener">${lists
          .map(
            ({ label, entries }) => `
      <section><h2>${escape(label)}</h2>
      ${entries.map((entry) => `<button class="hit" name="entry" value="${entry.number}">${passage(entry)}</button>`).join("") || "No entries."}</section>`,
          )
          .join("")}</form>`
      : "<p>No matching entries. Try different words or clear a filter.</p>";
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Past sessions · GroveMemory</title><link rel="icon" href="data:,"><link rel="stylesheet" href="style.css"><style>${style}</style>
  <main class="wrap"><small>GroveMemory · On this computer</small><h1>${session ? "Session" : "Past sessions"}</h1>
  ${session ? "" : search(form, zone)}
  ${notes.map((note) => `<p role="status">${escape(note)}</p>`).join("")}
  ${content}</main></html>`;
}

function allowed(req: IncomingMessage, host: string) {
  const { headers } = req;
  const origin = "http://" + host;
  const site = headers["sec-fetch-site"];
  return (
    headers.host === host &&
    req.headersDistinct.host?.length === 1 &&
    (headers.origin === undefined || headers.origin === origin) &&
    (headers.referer === undefined || headers.referer.startsWith(origin + "/")) &&
    (site === undefined || site === "same-origin" || site === "none") &&
    (req.method === "GET" || (req.method === "POST" && headers.origin === origin))
  );
}

export async function servePast(env: NodeJS.ProcessEnv) {
  const path = "/" + randomBytes(32).toString("base64url") + "/";
  const zone = timeZoneOf(env);
  const [sheet, font] = await Promise.all([
    readPageFile("style.css"),
    readPageFile("familjen.woff2"),
  ]);
  const css = new TextDecoder().decode(sheet).replaceAll('url("/page/', 'url("');
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
    );
    if (!allowed(req, host) || !req.url?.startsWith(path)) return res.writeHead(403).end();
    if (req.method === "GET") {
      const asset = req.url.slice(path.length);
      if (asset === "style.css") return res.writeHead(200, { "Content-Type": "text/css" }).end(css);
      if (asset === "familjen.woff2")
        return res.writeHead(200, { "Content-Type": "font/woff2" }).end(font);
    }
    if (req.url !== path) return res.writeHead(404).end();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString());
      const view = await ownerHistory(env, req.method === "POST" ? form : undefined);
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(render(view, form, zone));
    } catch {
      res
        .writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
        .end("Could not read session history. Check the search and the local store.");
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local address.");
  const host = "127.0.0.1:" + address.port;
  return { server, url: "http://" + host + path };
}

if (import.meta.main) console.log((await servePast(process.env)).url);
