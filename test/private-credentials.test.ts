import assert from "node:assert/strict";
import { test } from "node:test";
import { createKey } from "@clockgrove/groveindex";
import { testRedactor } from "./helpers/redactor.ts";

test("GroveMemory keys disappear in every paste context", async () => {
  const redactor = testRedactor();
  for (let i = 0; i < 200; i++) {
    const { secret } = createKey({ scope: "write", label: "" });
    for (const template of ["@", "Use @ here.", '"@"', "[pasted] @"]) {
      // Separate items so one match cannot hide a missed match in another context.
      const [out] = await redactor.redact([template.replace("@", secret)], { readNames: false });
      assert.ok(out?.replace(/\[secret:[\da-f]{10}\]/, "@") === template);
    }
  }
});

test("OTP provisioning addresses disappear in full", async () => {
  const address = "otpauth://totp/Orchard:fern%40example.org?secret=ABCD2345&issuer=Orchard";
  const [out, assigned] = await testRedactor().redact(
    [
      `Scan <${address}> here.`,
      "secret=otpauth://hotp/Orchard?secret=ABCD2345&counter=0 release42",
    ],
    { readNames: false },
  );
  assert.match(assigned ?? "", /^secret=\[secret:[\da-f]{10}\] release42$/);
  assert.match(out ?? "", /^Scan <\[secret:[\da-f]{10}\]> here\.$/);
});

test("OTP labels keep apostrophes and parentheses inside the redaction", async () => {
  for (const issuer of ["Orchard (Prod)", "Fern's Orchard", "Fern's (Orchard (Prod))"]) {
    const name = encodeURIComponent(issuer);
    const address = `otpauth://totp/${name}:fern%40example.org?secret=ABCD2345&issuer=${name}`;
    const [out, quoted] = await testRedactor().redact([`[Scan](${address}).`, `'${address}'`], {
      readNames: false,
    });
    assert.match(quoted ?? "", /^'\[secret:[\da-f]{10}\]'$/);
    assert.match(out ?? "", /^\[Scan\]\(\[secret:[\da-f]{10}\]\)\.$/);
  }
});

test("Claude Code session links disappear in full", async () => {
  const link = "claude.ai/code/session_01FernGrove?view=full#step";
  for (const prefix of ["https://", ""]) {
    const [out] = await testRedactor().redact([`See (${prefix}${link}).`], { readNames: false });
    assert.match(out ?? "", /^See \(\[secret:[\da-f]{10}\]\)\.$/);
  }
});

test("Claude Code links in Markdown emphasis leave the delimiters", async () => {
  for (const prefix of ["https://", ""]) {
    const [out] = await testRedactor().redact([`_${prefix}claude.ai/code/session_01FernGrove_.`], {
      readNames: false,
    });
    assert.match(out ?? "", /^_\[secret:[\da-f]{10}\]_\.$/);
  }
});

test("hex digests and commit hashes stay in ordinary text", async () => {
  const texts = [
    "The digest is 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.",
    "Use commit 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b or 9f86d08.",
  ];
  assert.deepEqual(await testRedactor().redact(texts, { readNames: false }), texts);
});

test("a credential disappears whole in each way that code and commands write it", async () => {
  for (const [before, value, after] of [
    ['password := "', "s3cr3t-value", '"'],
    ["'password' => '", "s3cr3t-value", "'"],
    ['const password: string = "', "s3cr3t-value", '"'],
    ['password: Optional[str] = "', "s3cr3t-value", '"'],
    ['{"password":"', 'ab1\\"cdefgh', '"}'],
    ["password = '", "it\\'s1secret", "'"],
    ['"{\\"password\\":\\"', "s3cr3t-value", '\\"}"'],
    ["db_password: '", "correct horse 9", "'"],
    ["postgres://app:", "P@ssw0rd1", "@db.fern/x"],
    ["open('http://app:", "hunter2", "@0.0.0.0').then(() => tell('me@fern'))"],
    ["curl -u 'me:", "correct horse 9", "' url"],
  ] as const) {
    const [out] = await testRedactor().redact([before + value + after], { readNames: false });
    assert.equal(out?.replace(/\[secret:[\da-f]{10}\]/, value), before + value + after);
    assert.ok(!out.includes(value), out);
  }
});

test("ordinary code about tokens and passwords stays", async () => {
  const texts = [
    "if (token.type === 'block-map') return",
    "tokens.map(token => token.trim())",
    "login(token: Token, password: string): void",
    'tokens: "about 3 for each page"',
    "Password: Required",
  ];
  assert.deepEqual(await testRedactor().redact(texts, { readNames: false }), texts);
});
