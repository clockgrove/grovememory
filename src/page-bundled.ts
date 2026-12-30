/** The page's files as part of the Worker, which has no disk. `page-files.ts` reads them from one. */
import mono from "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2";
import familjen from "@fontsource-variable/familjen-grotesk/files/familjen-grotesk-latin-wght-normal.woff2";
import italic from "@fontsource-variable/familjen-grotesk/files/familjen-grotesk-latin-wght-italic.woff2";
import marked from "../node_modules/marked/lib/marked.esm.js";
import acorn from "./page/acorn.webp";
import activity from "./page/activity.js";
import chart from "./page/chart.js";
import deck from "./page/deck.js";
import elements from "./page/elements.js";
import icon from "./page/icon.png";
import index from "./page/index.html";
import logo from "./page/logo.png";
import markdown from "./page/markdown.js";
import memory from "./page/memory.js";
import score from "./page/score.js";
import squirrel from "./page/squirrel.webp";
import stump from "./page/stump.webp";
import style from "./page/style.css";
import view from "./page/view.js";
import type { PageFiles } from "./page.ts";

export const BUNDLED: PageFiles = {
  "index.html": index,
  "style.css": style,
  "activity.js": activity,
  "chart.js": chart,
  "deck.js": deck,
  "elements.js": elements,
  "markdown.js": markdown,
  "marked.js": marked,
  "score.js": score,
  "view.js": view,
  "memory.js": memory,
  "familjen.woff2": new Uint8Array(familjen),
  "italic.woff2": new Uint8Array(italic),
  "geist-mono.woff2": new Uint8Array(mono),
  "acorn.webp": new Uint8Array(acorn),
  "icon.png": new Uint8Array(icon),
  "logo.png": new Uint8Array(logo),
  "squirrel.webp": new Uint8Array(squirrel),
  "stump.webp": new Uint8Array(stump),
};
