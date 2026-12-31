import { join } from "node:path";
import { writeWhole } from "../src/whole-file.ts";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { copyFile, cp, readFile, rm } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
execFileSync("tsc", ["-p", "tsconfig.pack.json"], { stdio: "inherit" });
await cp("src/page", "dist/src/page", {
  recursive: true,
  filter: (path) => !path.endsWith("tsconfig.json"),
});
await cp("groveindex/Dockerfile", "dist/groveindex/Dockerfile");

// Wrangler loads the browser module as text. npm may hoist marked above this package.
await copyFile(fileURLToPath(import.meta.resolve("marked")), "dist/src/page/marked.js");
const page = "dist/src/page-bundled.js";
await writeWhole(
  page,
  (await readFile(page, "utf8")).replace(
    "../node_modules/marked/lib/marked.esm.js",
    "./page/marked.js",
  ),
  { mode: 0o666 },
);
const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
config.main = "src/worker.js";
await writeWhole("dist/wrangler.jsonc", JSON.stringify(config, null, 2), { mode: 0o666 });
for (const part of ["decisions", "deploy"]) {
  for (const file of ["package.json", "package-lock.json"])
    await cp(join("parts", part, file), join("dist/parts", part, file));
}
