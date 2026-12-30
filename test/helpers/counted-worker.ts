import worker, { type Env, Memory as WorkerMemory } from "../../src/worker.ts";
export * from "../../src/worker.ts";

export class Memory extends WorkerMemory {
  #calls = 0;
  calls() {
    return this.#calls;
  }
  override fetch(request: Request) {
    this.#calls++;
    return super.fetch(request);
  }
  override isReady() {
    this.#calls++;
    return super.isReady();
  }
}

// Count the Worker's own log lines, without counting the test harness's output.
let lines = 0;
for (const method of ["error", "warn", "log", "info", "debug"] as const) {
  const write = console[method];
  console[method] = (...args) => {
    lines++;
    write(...args);
  };
}
export default {
  ...worker,
  async fetch(request: Request, env: Env) {
    const response = await worker.fetch(request, env);
    const answer = new Response(response.body, response);
    answer.headers.set("X-Log-Lines", String(lines));
    return answer;
  },
};
