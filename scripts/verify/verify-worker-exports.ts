/**
 * A Worker's entry file may export only what the runtime can bind: functions, classes (the Durable Objects) and the
 * default handler. Anything else, a constant say, stops the Worker from starting, and neither a build nor
 * `wrangler deploy --dry-run` says so.
 *
 *   npx tsx scripts/verify/verify-worker-exports.ts
 */
import * as site from "../../cloudflare/worker.js";
import * as www from "../../cloudflare/www/worker.js";

let failed = 0;
for (const [file, entry] of [["cloudflare/worker.js", site], ["cloudflare/www/worker.js", www]] as const) {
  const bad = Object.entries(entry).filter(([name, value]) =>
    name === "default" ? typeof (value as { fetch?: unknown } | undefined)?.fetch !== "function" : typeof value !== "function",
  );
  console.log(`${bad.length ? "FAIL" : "PASS"}  ${file}: every export is a function, a class or the default handler  ${bad.map(([n]) => n).join(", ")}`);
  if (bad.length) failed++;
}

if (failed) process.exit(1);
console.log("\nAll Worker export checks passed");
