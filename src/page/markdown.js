/** @import { MarkedToken, Token, Tokens } from "marked" */
import { h, quoted } from "./elements.js";
import { lexer, Tokenizer } from "./marked.js";

/** @param {string} words */
function parse(words) {
  const used = new Set();
  // Link tokens omit the reference name. Observe Marked's normalized lookup
  // so even two definitions with the same destination stay distinct.
  const tokenizer = new Tokenizer();
  const resolve = tokenizer.reflink.bind(tokenizer);
  tokenizer.reflink = (src, links) =>
    resolve(
      src,
      new Proxy(links, {
        get(target, key) {
          if (typeof key === "string") used.add(key);
          return Reflect.get(target, key);
        },
      }),
    );
  const tokens = lexer(words, { tokenizer, gfm: true });
  const plain = tokens.every(
    (t) =>
      t.type === "space" ||
      (t.type === "paragraph" &&
        t.tokens?.every(
          (/** @type {Token} */ child) => child.type === "text" || child.type === "escape",
        )),
  );
  return { tokens, used, plain };
}

/** A preview uses the same tokens without making elements. @param {string} words */
export function preview(words) {
  const { tokens, used, plain } = parse(words);
  const text = plain ? words : draw(tokens, true, used).join("");
  return text.replace(/\s+/g, " ").trim();
}

/** @param {string} words */
export function quote(words) {
  const { tokens, used, plain } = parse(words);
  // Keep the original whitespace and quotation marks for ordinary speech.
  return plain ? quoted(words) : h("div", { class: "markdown" }, draw(tokens, false, used));
}

/** @param {Token[]} tokens @param {boolean} short @param {Set<string>} used @returns {(string | HTMLElement)[]} */
function draw(tokens, short, used) {
  return /** @type {MarkedToken[]} */ (tokens).flatMap((token) => {
    /** @param {Token[]} children */
    const inside = (children) => draw(children, short, used);
    /** @param {string} tag @param {Token[]} children */
    const block = (tag, children) =>
      short ? [...inside(children), " "] : h(tag, {}, inside(children));
    switch (token.type) {
      case "paragraph":
        return block("p", token.tokens);
      case "list_item":
        return block("li", token.tokens);
      case "blockquote":
        return token.text ? block("blockquote", token.tokens) : token.raw;
      case "heading":
        if (/\n {0,3}-{1,2}[ \t]*\n?$/.test(token.raw)) return token.raw;
        return token.text ? block("h" + token.depth, token.tokens) : token.raw;
      case "list":
        if (token.items.every((item) => !item.text)) return token.raw;
        return short
          ? inside(token.items)
          : h(
              token.ordered ? "ol" : "ul",
              { start: token.start === "" ? undefined : token.start },
              inside(token.items),
            );
      case "strong":
      case "em":
      case "del":
        return short ? inside(token.tokens) : h(token.type, {}, inside(token.tokens));
      case "code": {
        // GFM accepts an opening fence through end of input. Keep unfinished fences visible.
        const fence = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1];
        if (fence) {
          const closing = /\n {0,3}(`+|~+)\s*$/.exec(token.raw)?.[1];
          if (!closing?.startsWith(fence)) return token.raw;
        }
        return short ? token.text + " " : h("pre", {}, h("code", {}, token.text));
      }
      case "codespan":
        return short ? token.text : h("code", {}, token.text);
      case "table": {
        /** @param {Tokens.TableCell[]} cells */
        const row = (cells) =>
          h(
            "tr",
            {},
            cells.map((cell) => h(cell.header ? "th" : "td", {}, inside(cell.tokens))),
          );
        if (short)
          return [token.header, ...token.rows].flatMap((cells) =>
            cells.flatMap((cell) => [...inside(cell.tokens), " "]),
          );
        return h(
          "div",
          { class: "scroll" },
          h("table", {}, h("thead", {}, row(token.header)), h("tbody", {}, token.rows.map(row))),
        );
      }
      case "link": {
        const label = inside(token.tokens);
        const url = URL.parse(token.href);
        if (short || !url || (url.protocol !== "https:" && url.protocol !== "http:")) return label;
        return h("a", { href: url.href, target: "_blank", rel: "noopener noreferrer" }, label);
      }
      case "image":
        return token.text ? draw(token.tokens, true, used) : token.raw;
      case "br":
        return short ? " " : h("br");
      case "space":
        return short ? " " : "";
      case "text":
        return token.tokens ? inside(token.tokens) : token.text;
      case "escape":
        return token.text;
      case "def":
        return used.has(token.tag) ? "" : token.raw;
      default:
        // In particular, HTML is always a text node.
        return token.raw;
    }
  });
}
