import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { test } from "node:test";
import "../src/models.ts";

test("startup gives each address 2.5 seconds in every local client", () => {
  // Separate processes so one client's setting cannot hide a missing import in another.
  for (const client of ["./src/hook.ts", "./src/models.ts", "./scripts/cloudflare.ts"]) {
    const timeout = execFileSync(
      process.execPath,
      [
        "--import",
        client,
        "--eval",
        "console.log(require('node:net').getDefaultAutoSelectFamilyAttemptTimeout())",
      ],
      { encoding: "utf8" },
    );
    assert.equal(timeout.trim(), "2500", client);
  }
});

test("a refused address leads straight to the next address", async (t) => {
  const server = createServer((socket) => socket.end());
  t.after(() => {
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  const start = performance.now();
  const socket = createConnection({
    host: "local.example",
    port: address.port,
    autoSelectFamily: true,
    lookup(_host, _options, done) {
      done(null, [
        { address: "127.0.0.2", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]);
    },
  });
  t.after(() => {
    socket.destroy();
  });
  const failures: string[] = [];
  socket.on("connectionAttemptFailed", (ip, _port, _family, error) => {
    failures.push(ip, (error as NodeJS.ErrnoException).code ?? "");
  });
  await once(socket, "connect");
  assert.ok(performance.now() - start < 2500, "waited for the address timeout after refusal");
  assert.deepEqual(failures, ["127.0.0.2", "ECONNREFUSED"]);
  assert.equal(socket.remoteAddress, "127.0.0.1");
});
