/** Keep the end, where a session asks, dropping a low surrogate left by the cut. */
export function replyEnd(reply: string) {
  return reply
    .slice(-500)
    .replace(/^[\uDC00-\uDFFF]/, "")
    .toWellFormed();
}
