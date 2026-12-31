/**
 * Private values with a shape of their own: published credential formats, checksums, and the place a
 * value stands in, such as after the name of a password. No judgement, and nothing is sent anywhere.
 */
import { isIPv4, isIPv6 } from "node:net";

export interface Found {
  type: "secret" | "email" | "phone" | "ip" | "card" | "iban" | "id-number" | "user";
  start: number;
  end: number;
}

const digits = (value: string) => value.replace(/\D/g, "");

/** The Luhn checksum, on a length and first digits that a card network uses. */
function isCard(value: string) {
  const number = digits(value);
  const issued =
    /^(?:4(?:\d{12}|\d{15}|\d{18})|(?:5[1-5]|2[2-7])\d{14}|3[47]\d{13}|3[068]\d{12}|(?:6011|65|35|62)\d{12,14})$/;
  const sum = [...number].reverse().reduce((total, digit, at) => {
    const twice = Number(digit) * (at % 2 ? 2 : 1);
    return total + (twice > 9 ? twice - 9 : twice);
  }, 0);
  return issued.test(number) && sum % 10 === 0;
}

function isIban(value: string) {
  const plain = value.replace(/ /g, "");
  const moved = (plain.slice(4) + plain.slice(0, 4)).replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55),
  );
  return [...moved].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0) === 1;
}

/** Not a private, local or whole-network address, nor a version such as 126.0.0.0. */
const isPublicIPv4 = (value: string) =>
  isIPv4(value) &&
  !/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|22[4-9]|2[3-5]\d)\.|\.0$/.test(value);
const isPublicIPv6 = (value: string) =>
  isIPv6(value) && /\d/.test(value) && !/^(?:::|fe[89ab]|f[cd])/i.test(value);

/** What stands where a value would, and is not one. */
const isStandIn = (value: string) =>
  /^(?:[$<{[(%]|process\.|env\.|os\.)|\(|^(.)\1*$|^(?:your|my|example|changeme)[-_]|^sha\d+[:-]/i.test(
    value,
  );

/** A value named as a secret. A digit or a mix of kinds tells it from a word or a type. */
function isAssigned(value: string, { groups }: RegExpExecArray) {
  // Unquoted counts can include the closing delimiters of the surrounding log entry.
  if (!groups?.quote && /tokens$/i.test(groups?.name ?? "") && /^\d+[}\])]+$/.test(value))
    return false;
  if (isStandIn(value)) return false;
  return /\d/.test(value) ? /[^\d.,]/.test(value) : /[a-z][^\w\s]+[a-z]/i.test(value);
}

/** A user every machine of a kind has names nobody. */
const isPerson = (user: string) =>
  !/^(?:root|runner|node|ubuntu|debian|user|username|app|admin|vscode|shared|public|default|you|me|name|linuxbrew)$/i.test(
    user,
  );

const NAMES_A_SECRET =
  "[\\w.-]*(?:secret|token|passw(?:or)?d|passphrase|passcode|(?<![a-z])(?:pass|pwd|pw)|credential|signature|(?:api|private|access|account|signing|encryption|auth)[_ -]?key)[\\w.-]*";

// `=`, `:`, `:=` and `=` after the type of a text.
const ASSIGNS = String.raw`:\s*(?:(?:const )?(?:string|str|&(?:'static )?str)|Optional\[str\])(?:\s*\|\s*(?:None|null|undefined))?\s*=|:=|=>|=(?!=)|:`;

// Native Windows paths, those on another machine, and drives mounted by WSL or Git Bash.
const PROFILE = String.raw`(?:[a-z]:[/\\]{1,2}|(?<![\w/])\/(?:mnt\/)?[a-z]\/|(?<![\w\\])\\{1,2}|(?<![\w\\])\\{2,4}[\w.-]+\\{1,2})users[/\\]{1,2}`;
const COMPONENT = String.raw`(?:\\ |[^/\\:*?"\x60<>|\r\n])+?`;

// The user's folder under `/home` or `/Users` is one part of a path, without spaces. Text is often
// written without spaces beside it in another script, so it ends where that begins.
const HOME_USER = String.raw`(?:[\p{sc=Latin}\p{M}\p{N}_.-]*[\p{sc=Latin}\p{M}\p{N}_]|(?:(?!\p{sc=Latin})[\p{L}\p{M}\p{N}_.-])*(?!\p{sc=Latin})[\p{L}\p{M}\p{N}_])`;

// A label of a domain, and its last one, which ends where another script begins. What follows a colon
// is a path or a port, so that is a host.
const LABEL = String.raw`(?:[\p{sc=Latin}\p{M}\p{N}-]+|[\p{M}\p{N}-]*(?!\p{sc=Latin})\p{L}(?:(?!\p{sc=Latin})[\p{L}\p{M}\p{N}-])*)`;
const TOP = String.raw`(?:xn--[a-z\d-]+|[\p{sc=Latin}\p{M}]{2,}|(?:(?!\p{sc=Latin})[\p{L}\p{M}]){2,})(?![\w\p{sc=Latin}\p{M}]|:\S)`;

/** Each pattern's `value` group is what is private; without one, the whole match is. */
const FORMATS: [Found["type"], RegExp, ((value: string, match: RegExpExecArray) => boolean)?][] = [
  ["secret", /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*-----|$)/g],
  ["secret", /\bAGE-SECRET-KEY-1[A-Z0-9]{50,}/g],
  ["secret", /gidx_[a-z0-9-]+_[\da-f]{32}_[\da-f]{64}/gi],
  // Code hosts, package registries and clouds
  ["secret", /\b(?:gh[oprsu]_[A-Za-z0-9]{36,}|github_pat_\w{60,}|gl[a-z]{2,5}-[\w-]{20,})/g],
  [
    "secret",
    /\b(?:npm_[A-Za-z0-9]{36}|pypi-[\w-]{50,}|dckr_pat_[\w-]{20,}|vc[a-z]_[A-Za-z0-9]{20,})/g,
  ],
  ["secret", /\b(?:AKIA|ASIA)[A-Z2-7]{16}\b/g],
  ["secret", /\b(?:AIza[\w-]{35}|GOCSPX-[\w-]{20,}|ya29\.[\w.-]{20,}|do[opr]_v1_[a-f0-9]{64})/g],
  // Model providers, payments and messaging
  ["secret", /\bsk-(?:ant-|or-|proj-)?[\w-]{20,}/g, (value) => /\d/.test(value)],
  [
    "secret",
    /\b(?:hf|r8|gsk|lin_api|re|pplx|xai)[_-][A-Za-z0-9]{28,}/g,
    (value) => /\d/.test(value),
  ],
  ["secret", /\b(?:[rs]k_(?:live|test)|whsec)_[A-Za-z0-9+/=]{16,}/g],
  ["secret", /\bxox[a-z]-[\w-]{20,}|\bxapp-[\w-]{20,}/g],
  ["secret", /\bSG\.[\w-]{16,}\.[\w-]{16,}/g],
  ["secret", /(?<!\d)\d{8,10}:AA[\w-]{33}(?![\w-])/g],
  ["secret", /\b[A-Za-z0-9_-]{23,28}\.[\w-]{6}\.[\w-]{27,}/g, (value) => /\d/.test(value)],
  [
    "secret",
    /(?<=hooks\.slack\.com\/services\/|discord(?:app)?\.com\/api\/webhooks\/)[\w/-]{20,}/g,
  ],
  ["secret", /(?<=:\/\/\S*?[?&~;,/](?:hmac|sig)=)[\w%-]{16,}/g],
  ["secret", /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g],
  // By the place it stands in
  ["secret", /:\/\/[^\s:@/]{0,64}:(?<value>[^\s@/]{3,})@/g, (value) => !isStandIn(value)],
  // The last `@` before the path ends the password. Outside quotes, as more can follow a link.
  ["secret", /:\/\/[^\s:@/]{0,64}:(?<value>[^\s/?#"'`<>]{3,})@/g, (value) => !isStandIn(value)],
  ["secret", /\b(?:Bearer|Basic)\s+(?<value>[\w.~+/=-]{16,})/g, (value) => /\d/.test(value)],
  ["secret", /\s(?:-u|--user)[\s=]+[^\s:]+:(?<value>[^\s'"]{4,})/g, (value) => !isStandIn(value)],
  [
    "secret",
    /\s(?:-u|--user)[\s=]+(["'])[^\s:"']+:(?<value>(?:(?!\1)[^\r\n]){4,})\1/g,
    (value) => !isStandIn(value),
  ],
  [
    "secret",
    /\b(?:mysql\w*|sshpass)\b[^\n]*?\s-p(?<value>[^\s'"]{4,})/g,
    (value) => !isStandIn(value),
  ],
  [
    "secret",
    new RegExp(
      `(?<![\\w.-])(?<name>${NAMES_A_SECRET})\\\\*["']?\\s*(?:${ASSIGNS}|\\s(?:is|to)\\s|\\s)\\s*(?<quote>(?:\\\\*["'\`])?)(?<value>[^\\s"'\`,;]{6,}(?<!\\\\))`,
      "gi",
    ),
    isAssigned,
  ],
  // Between quotes a value can hold escaped quotes, and one that people type can hold spaces.
  ...['"', "'"].map((quote): (typeof FORMATS)[number] => [
    "secret",
    new RegExp(
      `(?<![\\w.-])(?<name>${NAMES_A_SECRET})["']?\\s*(?:${ASSIGNS})\\s*(?<quote>${quote})(?<value>(?:[^${quote}\\\\\\r\\n]|\\\\.){6,})${quote}`,
      "gi",
    ),
    (value, match) =>
      isAssigned(value, match as RegExpExecArray) &&
      (!/\s/.test(value) ||
        (value.length <= 64 &&
          /pass(?:word|phrase|code|wd)?$|pwd$/i.test(match.groups?.name ?? ""))),
  ]),
  // Ways to reach or charge a person
  [
    "email",
    new RegExp(
      String.raw`(?<![\p{L}\p{M}\p{N}_.%+-])(?!git@|no-?reply@)[\p{L}\p{M}\p{N}_.%+-]+@(?<!:\/\/[^\s/?]{0,1000})(?!\d+\.\d+\.)[\p{L}\p{M}\p{N}-]+(?:\.${LABEL})*\.${TOP}`,
      "gu",
    ),
  ],
  [
    "phone",
    /(?<![\w.+-])\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?){2,6}(?![\w-])/g,
    (v) => {
      const { length } = digits(v);
      return length >= 8 && length <= 15;
    },
  ],
  ["phone", /(?<![\w.+/-])(?:1[ .-])?(?:\(\d{3}\) ?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-]|\.\d)/g],
  // With nothing between its digits only the word before tells it from an id or a time.
  [
    "phone",
    /\b(?:tele)?(?:phone|mobile|tel|sms|whatsapp)(?: number| no\.?)?(?: is)?[ :=]{1,3}(?<value>[2-9]\d{2}[2-9]\d{6})(?!\w|\.\d)/gi,
  ],
  ["card", /(?<![\w.-])\d(?:[ -]?\d){12,18}(?![\w-]|\.\d)/g, isCard],
  ["iban", /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g, isIban],
  ["id-number", /(?<![\w-])(?!000|666|9)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\w-])/g],
  ["ip", /(?<![\w.-])(?:\d{1,3}\.){3}\d{1,3}(?![\w-]|\.\d)/g, isPublicIPv4],
  ["ip", /(?<![\w:.])[\da-f]{1,4}:[\da-f:]{3,}(?![\w:])/gi, isPublicIPv6],
  // Spaces belong to the profile only inside quotes or before another path component.
  ["user", new RegExp(`(["'\x60])${PROFILE}(?<value>${COMPONENT})\\1`, "giu"), isPerson],
  [
    "user",
    new RegExp(String.raw`${PROFILE}(?<value>${COMPONENT})(?<!\s)(?=\/|\\(?! ))`, "giu"),
    isPerson,
  ],
  [
    "user",
    new RegExp(
      String.raw`${PROFILE}(?<value>(?:\\ |[\p{L}\p{M}\p{N}_.-])*[\p{L}\p{M}\p{N}_])`,
      "giu",
    ),
    isPerson,
  ],
  ["user", new RegExp(String.raw`(?<=[/\\](?:home|Users)[/\\]{1,2})${HOME_USER}`, "gu"), isPerson],
  ["user", /(?<=[/\\]-(?:home|Users)-)[\p{L}\p{M}\p{N}_]+/gu, isPerson],
];

/** How often neighbours are of another kind: about 0.6 in random letters and digits, 0.3 in words. */
function changes(value: string) {
  const kinds = value.replace(/[a-z]/g, "a").replace(/[A-Z]/g, "A").replace(/\d/g, "0");
  let count = 0;
  for (let at = 1; at < kinds.length; at++) if (kinds[at] !== kinds[at - 1]) count++;
  return count / kinds.length;
}

const PRIVATE_LINK =
  /(?<![a-z0-9])(?:otpauth:\/\/[^\s"`<>|[\]]+|(?:https?:\/\/|(?<![@./:-]))claude\.ai\/code\/session_[^\s"'`<>|()[\]]+)(?<![.,:;!*])/gi;

/** OTP labels can contain raw apostrophes and parentheses, even at the end of the issuer. */
function privateLinkLength(value: string, text: string, start: number) {
  let end = value.length;
  if (text[start - 1] === "'" && value.endsWith("'")) end--;
  while (text[start - 1] === "_" && value[end - 1] === "_") {
    start--;
    end--;
  }
  if (value[end - 1] === ")") {
    let balance = 0;
    for (const char of value) {
      if (char === "(") balance++;
      if (char === ")") balance--;
    }
    while (balance < 0 && value[end - 1] === ")") {
      end--;
      balance++;
    }
  }
  return end;
}

/** A link as far as its query, with a scheme or a bare host, and what follows `#`. */
// Check the boundary before looking ahead for a bare host. Inside a lookbehind the order
// reverses, scanning the rest of a long word again at every character.
const LINK =
  /(?:(?<=\b[a-z][a-z+]*:\/\/)|(?<![\w@./:-])(?=(?:[\w-]+\.)+[a-z]{2,}\/))(?<host>[^\s/?#"'`<>|()[\]]+)(?<path>[^\s?#"'`<>|()[\]]*)(?:\?[^\s#"'`<>|()[\]]*)?(?<hash>#[^\s"'`<>|()[\]]*)?/dgi;

/** Words in a link that say what follows lets its holder in, or lets them write. */
const GRANTS =
  /^(?:(?:web)?hooks?|webhookb2|invit(?:es?|ations?)|joinchat|reset|resetpassword|passwords?|passwordless|verify|verifyemail|verification|confirm|confirmation|activate|activation|magic|magiclink|onetime|otp|tokens?|secrets?|keys?|signed|unsubscribe)$/i;
/** Whole hosts whose paths do. */
const GRANTING_HOST = /^(?:discord\.gg|chat\.whatsapp\.com|(?:www\.)?privnote\.com)$/i;
/** Words that say what follows is the id of a thing: a document, or something in a code host. */
const NAMES_A_THING =
  /^(?:d|documents?|spreadsheets|presentation|forms|files?|folders?|artifacts?|design|board|commits?|tree|blob|raw|blame|compare|issues?|pulls?|merge_requests|actions|runs?|jobs?|releases|packages?|sessions?|images?|assets|static|media)$/i;

const UUID = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i;

const isMixed = (value: string) => /[a-z]/.test(value) && /[A-Z]/.test(value);

/** Whether a part of a path was made by a machine: words, dates, numbers and versions were not. */
function isRandom(part: string) {
  if (UUID.test(part)) return true;
  const joined = part.replace(/[-_]/g, "");
  if (joined.length >= 16 && isMixed(joined) && /\d/.test(joined) && changes(joined) >= 0.5)
    return true;
  return part.split(/[^A-Za-z0-9]+/).some((piece) => {
    if (piece.length < 8 || /^\d+(?:T\d+Z?)?$/.test(piece)) return false;
    // `OAuth2Login` changes kind as often as some random strings of small letters do.
    const mixed = isMixed(piece);
    if (!/\d/.test(piece)) return mixed && piece.length >= 16 && changes(piece) >= 0.42;
    return changes(piece) >= (mixed ? 0.42 : piece.length < 16 ? 0.28 : 0.15);
  });
}

/** A long random part, wherever it stands. A digest or a file's name is not one. */
const isLongRandom = (part: string) =>
  part.length >= 32 &&
  !NAMES_A_THING.test(part.split("_")[0] ?? "") && // such as `session_` and its id
  !/\.[a-z]\w{1,4}$/i.test(part) &&
  part
    .replace(UUID, "")
    .split(/[^A-Za-z0-9]+/)
    .some(
      (piece) =>
        piece.length >= 12 &&
        /\d/.test(piece) &&
        changes(piece) >= (isMixed(piece) ? 0.42 : 0.28) &&
        !/^[\da-f]+(?:[LR]\d+)?$/i.test(piece), // with the line, in a link to a change
    );

/**
 * Credentials in the path of each link, such as a webhook's address or a one-time link. The words
 * before a part say what it is; with none, only a long random part counts.
 */
function inLink({ groups, indices }: RegExpExecArray): Found[] {
  const found: Found[] = [];
  const host = groups?.host ?? "";
  const wordsOf = (part: string) => part.replace(/([a-z])([A-Z])/g, "$1-$2").split(/[-_.]/);
  const grants = (part: string) => {
    const words = wordsOf(part);
    return words.length <= 3 && words.some((word) => GRANTS.test(word));
  };
  let means: "access" | "thing" | undefined;
  if (GRANTING_HOST.test(host) || host.split(".").some((label) => GRANTS.test(label)))
    means = "access";
  const wasGiven = means;
  for (const name of ["path", "hash"]) {
    const [from = 0] = indices?.groups?.[name] ?? [];
    if (name === "hash" && means === "thing") means = undefined;
    for (const { 0: part, index } of (groups?.[name] ?? "").matchAll(/[^/#]+/g)) {
      const value = part.replace(/[.,:;!*]+$/, "");
      const random =
        wasGiven && GRANTING_HOST.test(host) ? /^\+?[\w-]{6,}$/.test(value) : isRandom(value);
      if (means === "access" ? random : means !== "thing" && isLongRandom(value))
        found.push({ type: "secret", start: from + index, end: from + index + value.length });
      else if (NAMES_A_THING.test(value)) means = "thing";
      else if (grants(value)) means = "access";
    }
  }
  return found;
}

const SHA_PREFIX = /^sha\d+-/;
const UUIDS = new RegExp(UUID, "gi");

function isOpaque(value: string) {
  const rest = value.replace(UUIDS, "");
  return (
    rest.length >= 32 && !/^[\da-f-]+$/i.test(rest) && /\d/.test(rest) && changes(rest) >= 0.42
  );
}

/** Long random strings, but not a digest, a commit or a UUID. `links` are read by `inLink`. */
function* opaque(text: string, links: [start: number, end: number][]): Generator<Found> {
  let at = 0; // both come in the order they stand
  for (const { 0: value, index: start } of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/g)) {
    while ((links[at]?.[1] ?? text.length) <= start) at++;
    if ((links[at]?.[0] ?? text.length) <= start) continue;
    // A slash also belongs to base64. Keep mixed-case keys whole.
    if (value.includes("/") && !/[A-Z]/.test(value)) {
      for (const { 0: part, index } of value.matchAll(/[^/]{32,}/g)) {
        // Release directories can start with a hex digest followed by a short build label.
        if (!SHA_PREFIX.test(part) && isOpaque(part.replace(/^[\da-f]{32,}-/, "")))
          yield { type: "secret", start: start + index, end: start + index + part.length };
      }
      continue;
    }
    if (!isOpaque(value)) continue;
    if (SHA_PREFIX.test(value) || /sha\d+:$/.test(text.slice(Math.max(0, start - 9), start)))
      continue;
    yield { type: "secret", start, end: start + value.length };
  }
}

/** Every such value, in the order it stands. Those that overlap are one. */
export function findFormats(text: string): Found[] {
  // Keep offsets into the original while letting a credential follow its label on a marked line.
  text = text.replace(/[\v\f\u0085]/g, "\n");
  text = text.replace(/^\[(?:pasted|picked)\] /gm, (mark) => " ".repeat(mark.length));
  // A secret= assignment inside a private link would otherwise swallow its closing punctuation.
  const privateLinks: Found[] = [];
  text = text.replace(PRIVATE_LINK, (value: string, start: number) => {
    const length = privateLinkLength(value, text, start);
    privateLinks.push({ type: "secret", start, end: start + length });
    return "$".repeat(length) + value.slice(length);
  });
  const links = [...text.matchAll(LINK)];
  const spans = links.flatMap(({ indices }) =>
    ["host", "path", "hash"].flatMap((name) => {
      const span = indices?.groups?.[name];
      return span ? [span] : [];
    }),
  );
  const found = [...privateLinks, ...opaque(text, spans), ...links.flatMap(inLink)];
  // Nobody says a digest and nothing else, but that is how a key is handed over when one is asked for.
  const alone = /^\s*(?<value>(?=[a-f]*\d)(?=\d*[a-f])[\da-f]{32,128})\s*$/di.exec(text)?.indices
    ?.groups?.value;
  if (alone) found.push({ type: "secret", start: alone[0], end: alone[1] });
  for (const [type, pattern, holds] of FORMATS)
    for (const match of text.matchAll(pattern)) {
      const value = match.groups?.value ?? match[0];
      if (holds && !holds(value, match)) continue;
      const start = match.index + (match.groups?.value ? match[0].lastIndexOf(value) : 0);
      found.push({ type, start, end: start + value.length });
    }
  const kept: Found[] = [];
  for (const next of found.sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = kept.at(-1);
    if (!last || next.start >= last.end) kept.push(next);
    else last.end = Math.max(last.end, next.end);
  }
  return kept;
}
