import assert from "node:assert/strict";
import { test } from "node:test";
import { testRedactor } from "./helpers/redactor.ts";

test("complete international email addresses and Windows profiles are removed", async () => {
  const redactor = testRedactor();
  const [mail, paths] = await redactor.redact(
    [
      "To <élève+工房@post.example>, cc zoe\u0308@post.example.",
      String.raw`C:\Users\Fern Vale\work and "D:\Users\Aïda Reed" and C:/Users/Elm Hill/src`,
    ],
    { readNames: false },
  );
  assert.match(mail ?? "", /^To <\[email:[\da-f]{10}\]>, cc \[email:[\da-f]{10}\]\.$/);
  assert.match(
    paths ?? "",
    /^C:\\Users\\\[user:[\da-f]{10}\]\\work and "D:\\Users\\\[user:[\da-f]{10}\]" and C:\/Users\/\[user:[\da-f]{10}\]\/src$/,
  );
});

test("Windows paths preserve surrounding prose and relative source paths", async () => {
  const texts = [
    "Never write to C:\\Users\\fern without asking me first",
    "Keep `C:\\Users\\fern` out of it; use D: instead",
    "C:\\Users\\Public is fine to use",
    "Keep C:\\Users\\fern clear of /work",
    "src/x/users/service.ts handles login",
    "src\\users\\service.ts handles login",
    "Keep `C:\\Users\\Fern Vale` here",
  ];
  const result = await testRedactor().redact(texts, { readNames: false });
  assert.deepEqual(
    result.map((text) => text.replace(/\[user:[\da-f]{10}\]/g, "[user]")),
    texts.map((text) => text.replace(/fern|Fern Vale/, "[user]")),
  );
});

test("mounted Windows drives hide plain and escaped profile spaces", async () => {
  for (const root of ["/mnt/c/Users/", "/c/Users/"]) {
    const [bare] = await testRedactor().redact([root + "Fern\\ Vale here"], { readNames: false });
    assert.equal(bare?.replace(/\[user:[\da-f]{10}\]/, "[user]"), root + "[user] here");
    for (const name of ["Fern Vale", "Fern\\ Vale"]) {
      const [text] = await testRedactor().redact([root + name + "/work"], { readNames: false });
      assert.equal(text?.replace(/\[user:[\da-f]{10}\]/, "[user]"), root + "[user]/work");
    }
  }
});

/** What is removed stands in braces. */
const removed = async (...texts: string[]) => {
  const plain = texts.map((text) => text.replace(/[{}]/g, ""));
  const result = await testRedactor().redact(plain, { readNames: false });
  assert.deepEqual(
    result.map((text) => text.replace(/\[(?:user|email):[\da-f]{10}\]/g, "{}")),
    texts.map((text) => text.replace(/\{[^}]*\}/g, "{}")),
  );
};

test("the user in a home path is removed whole, in any script, and with spaces on Windows", () =>
  removed(
    "/home/{jörn}/work and /Users/{zoe\u0308.vale}/work",
    "/home/{工房の人}/work",
    "cd '/Users/{aïda}/work' && open \"/Users/{aïda}\"",
    "\\\\wsl$\\Ubuntu\\home\\{aïda}\\work",
    "D:\\Users\\{Jörn Hill}\\work and /mnt/c/Users/{Jörn Hill}/work",
    "\\\\press\\Users\\{Jörn Hill}\\work",
    'open "C:\\Users\\{Aïda Reed}"',
    "in /tmp/-home-{jörn}-work",
  ));

test("the words around a home path stay", () =>
  removed(
    'the error was "/home/{jörn} is not writable" so fix the mount',
    "mv /home/{jörn} docs/x",
    "/home/{jörn} Next Steps",
    'msg="/Users/{jörn} has 3 files", and `/home/{jörn} is a directory`',
    "copy /Users/{jörn} Downloads/a.zip here, then /home/{jörn} is full, see docs/x",
    "/home/{jörn} and docs/x, or copy /home/{jörn} to Backup/x",
    "keep /home/{jörn} clear of /work. See /home/{fern}. Then docs/x",
    "PATH=/home/{jörn}:/home/{fern},/home/{aïda}/x",
    "`/home/{fern}` and `docs/x`, /home/{fern}'s files",
    "看/home/{fern}的文件",
    "/home/node app/x, /home/$USER/x and /home/runner/x",
  ));

test("an email address is removed whole at a domain in any script, and the words around it stay", () =>
  removed(
    "to {fern@bücher.example}, {fern@post.bu\u0308cher.example}.",
    "to <{ферн@почта.рф}> и потом {fern@xn--bcher-kva.example}",
    "{fern@例え.みんな}。次に {fern@post.example}谢谢",
    "{fern@post.vermögensberatung}: ok",
    "clone git@bücher.example:garden/shed.git, foo@2.0.1.beta",
  ));

test("long text that is nearly a path or an address is read at once", async () => {
  const texts = [
    ["x@", "1."],
    ["x@", "あ1."],
    ["/home/", "Ab "],
    ["/home/", "ab\\ "],
    ["", "/home/"],
    ["", '{"gate":"shut","list":[1,2]},'],
    ["https://", "x@"],
  ].map(([start, part = ""]) => start + part.repeat(20_000));
  const start = performance.now();
  await testRedactor().redact(texts, { readNames: false });
  assert.ok(performance.now() - start < 10_000);
});

test("a hex value goes when it is all that was said, and stays as a digest in a sentence", async () => {
  const hex = "3fa9c1d2e07b".repeat(4).slice(0, 40);
  const texts = [hex, `[picked] ${hex}\n`, `Go back to ${hex} and build again`];
  const [alone, picked] = await testRedactor().redact(texts.slice(0, 2), {
    readNames: false,
  });
  assert.match(alone ?? "", /^\[secret:[\da-f]{10}\]$/);
  assert.match(picked ?? "", /^\[picked\] \[secret:[\da-f]{10}\]\n$/);
  assert.deepEqual(await testRedactor().redact([texts[2]!], { readNames: false }), [texts[2]]);
});
