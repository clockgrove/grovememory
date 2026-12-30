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
