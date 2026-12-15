// Lets Node 24 import the game's TypeScript modules as they are: "@/..." resolves to src/, extensionless relative
// imports find their .ts file, and JSON imports get their type attribute. Run node with --experimental-transform-types.
import { register } from "node:module";
import { join } from "node:path";

export function registerTsHooks(root) {
  const src = join(root, "src") + "/";
  const hooks = `
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
const SRC = ${JSON.stringify(src)};
const isFile = (p) => existsSync(p) && statSync(p).isFile();
export async function resolve(spec, ctx, next) {
  let s = spec;
  if (s.startsWith("@/")) s = pathToFileURL(SRC + s.slice(2)).href;
  else if ((s.startsWith("./") || s.startsWith("../")) && ctx.parentURL) s = new URL(s, ctx.parentURL).href;
  if (s.startsWith("file:")) {
    const p = fileURLToPath(s);
    for (const c of [p, p + ".ts", p + ".tsx", p + "/index.ts"]) if (isFile(c)) return next(pathToFileURL(c).href, ctx);
  }
  return next(spec, ctx);
}
export async function load(url, ctx, next) {
  if (url.endsWith(".json")) return next(url, { ...ctx, importAttributes: { type: "json" } });
  return next(url, ctx);
}`;
  register("data:text/javascript," + encodeURIComponent(hooks));
}
