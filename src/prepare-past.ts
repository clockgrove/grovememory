import { parentPort, workerData } from "node:worker_threads";
import { openRecord } from "./open.ts";
import { Ready } from "./ready.ts";

const record = openRecord({ ...process.env, GROVEMEMORY_DIR: workerData });
parentPort?.postMessage(await new Ready(workerData).preparePast(record));
