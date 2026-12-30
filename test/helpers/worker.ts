/** The Worker's own settings, for a machine without Docker: the index's server has no Container. */
import { readFileSync } from "node:fs";

const { secrets: _, ...settings } = JSON.parse(readFileSync("wrangler.jsonc", "utf8"));

const NO_INDEX = {
  GROVEINDEX_CONFIG_JSON: "{}",
  GROVEINDEX_API_KEY: "gidx_default_none_none",
};

/** `main` may be another file that has all that the Worker's own one exports. */
export const workerWith = (secrets: Record<string, string>, main: string = settings.main) => ({
  config: {
    ...settings,
    main,
    dev: { enable_containers: false },
    vars: { ...settings.vars, ...NO_INDEX, ...secrets },
  },
});
