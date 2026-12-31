import { parentPort, workerData } from "node:worker_threads";
import { join } from "node:path";
import { extendPast } from "./past-copy.ts";
import { LocalFolder } from "./storage.ts";

parentPort?.postMessage(new LocalFolder(workerData).pastStamps());
parentPort?.once("message", (batch) => {
  if (batch) extendPast(join(workerData, "holding.db"), batch);
});
