/**
 * The Worker, with an index server on this machine at `INDEX_HERE` where Cloudflare runs GroveIndex's
 * image in a Container. All else is the Worker's own, GroveIndex's look at the key included.
 */
import { DurableObject } from "cloudflare:workers";
import type { GroveIndexServer as Theirs } from "@clockgrove/groveindex/cloudflare";

import { Memory as WorkerMemory } from "../../src/worker.ts";
export * from "../../src/worker.ts";

/** Inspect the object's private key-value store alongside the SQL tables Wrangler exposes. */
export class Memory extends WorkerMemory {
  storedEntries() {
    return [...this.ctx.storage.kv.list()];
  }
}

export { default } from "../../src/worker.ts";

interface Env {
  INDEX_HERE: string;
  DEPLOYED_HERE: string;
  GROVEINDEX_DEPLOY: { id: string };
}
type Slot = Pick<Theirs, "keep" | "target" | "run" | "readiness" | "place" | "write" | "retire">;

/** The clock, which a test can set ahead, as GroveIndex gives an update 10 minutes. */
const clock = Date.now;

export class GroveIndexServer extends DurableObject<Env> implements Slot {
  override fetch(request: Request) {
    return fetch(new URL(new URL(request.url).pathname, this.env.INDEX_HERE), request);
  }

  // What GroveIndex's router asks of it. The test says what is deployed, and whether that is ready.
  async #deployed() {
    const answer = await fetch(this.env.DEPLOYED_HERE);
    const deployed = (await answer.json()) as {
      version: string;
      readiness: Awaited<ReturnType<Slot["readiness"]>>;
      aheadMs: number;
    };
    Date.now = () => clock() + deployed.aheadMs;
    return deployed;
  }
  keep() {
    return this.target();
  }
  async target() {
    return { version: (await this.#deployed()).version, deploy: this.env.GROVEINDEX_DEPLOY.id };
  }
  async run() {
    return (await this.#deployed()).version;
  }
  async readiness() {
    return (await this.#deployed()).readiness;
  }
  async place() {
    return "";
  }
  async write() {
    return true;
  }
  async retire() {
    return true;
  }
}
