/** What `rules` in `wrangler.jsonc` makes of the page's files. */
declare module "*.html" {
  const text: string;
  export default text;
}
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "*/page/activity.js" {
  const text: string;
  export default text;
}
declare module "*/page/deck.js" {
  const text: string;
  export default text;
}
declare module "*/page/chart.js" {
  const text: string;
  export default text;
}
declare module "*/page/elements.js" {
  const text: string;
  export default text;
}
declare module "*/page/markdown.js" {
  const text: string;
  export default text;
}
declare module "*/marked.esm.js" {
  const text: string;
  export default text;
}
declare module "*/page/memory.js" {
  const text: string;
  export default text;
}
declare module "*/page/score.js" {
  const text: string;
  export default text;
}
declare module "*/page/view.js" {
  const text: string;
  export default text;
}
declare module "*.woff2" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.webp" {
  const bytes: ArrayBuffer;
  export default bytes;
}
declare module "*.png" {
  const bytes: ArrayBuffer;
  export default bytes;
}
