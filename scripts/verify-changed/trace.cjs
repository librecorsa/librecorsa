// Preloaded into each suite by run.mjs: writes down every file, folder and missing path the suite asks about, so a
// pass can be reused while all of them are unchanged. Anything it can't follow (a child process, a worker, a native
// addon, the network) marks the run as one that must not be reused.
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const { isMainThread } = require("node:worker_threads");

const LOG = process.env.VERIFY_TRACE;
// Only the suite's own thread: a worker marks the run below, when it is started
if (LOG && isMainThread) install();

function install() {
  const fd = fs.openSync(LOG, "a");
  const write = fs.writeSync.bind(fs);
  const seen = new Set();
  const note = (kind, what) => {
    const line = `${JSON.stringify([kind, what])}\n`;
    if (!seen.has(line)) {
      seen.add(line);
      write(fd, line);
    }
  };
  const file = (kind, target) => {
    if (target instanceof URL) target = fileURLToPath(target);
    else if (Buffer.isBuffer(target)) target = target.toString();
    if (typeof target === "string") note(kind, path.resolve(target));
  };
  /** Replaces owner[name] with one that calls `before` with the same arguments first */
  const tap = (owner, name, before) => {
    const original = owner[name];
    if (typeof original !== "function") return;
    const wrapped = function (...args) {
      before(...args);
      return original.apply(this, args);
    };
    Object.assign(wrapped, original);
    if (original.native) wrapped.native = original.native;
    owner[name] = wrapped;
  };
  const writes = (flags) => typeof flags === "string" ? /[wa+]/.test(flags) : typeof flags === "number" && (flags & 3) !== 0;
  const read = (p) => file("read", p);
  const exists = (p) => file("exists", p);
  const list = (p, options) => file(options && typeof options === "object" && options.recursive ? "tree" : "list", p);
  const out = (p) => file("write", p);

  for (const api of [fs, fs.promises]) {
    for (const suffix of ["", "Sync"]) {
      tap(api, `readFile${suffix}`, read);
      tap(api, `open${suffix}`, (p, flags) => (writes(flags) ? out(p) : read(p)));
      tap(api, `copyFile${suffix}`, (from, to) => (read(from), out(to)));
      tap(api, `cp${suffix}`, (from, to) => (file("tree-contents", from), out(to)));
      tap(api, `readdir${suffix}`, list);
      tap(api, `opendir${suffix}`, list);
      tap(api, `stat${suffix}`, exists);
      tap(api, `lstat${suffix}`, exists);
      tap(api, `access${suffix}`, exists);
      tap(api, `writeFile${suffix}`, out);
      tap(api, `appendFile${suffix}`, out);
      tap(api, `mkdir${suffix}`, out);
      tap(api, `rename${suffix}`, (from, to) => (out(from), out(to)));
      tap(api, `glob${suffix}`, () => note("opaque", "a glob"));
    }
  }
  tap(fs, "existsSync", exists);
  tap(fs, "openAsBlob", read);
  tap(fs, "createReadStream", read);
  tap(fs, "createWriteStream", out);

  const childProcess = require("node:child_process");
  for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) {
    tap(childProcess, name, () => note("opaque", "a child process"));
  }
  const threads = require("node:worker_threads");
  const Worker = threads.Worker;
  threads.Worker = class extends Worker {
    constructor(script, options) {
      // tsx compiles through esbuild's own worker, which reads nothing of the repository's
      if (!/node_modules[\\/]esbuild[\\/]/.test(String(script))) note("opaque", "a worker thread");
      super(script, options);
    }
  };
  tap(process, "dlopen", () => note("opaque", "a native addon"));
  const net = require("node:net");
  tap(net.Socket.prototype, "connect", (...args) => {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof first === "object" && first ? first.host : args[1];
    if (typeof host === "string" && !["localhost", "127.0.0.1", "::1", os.hostname()].includes(host)) note("opaque", "the network");
  });
  // ESM importers (`import { readFileSync } from "node:fs"`) see the replaced functions too
  require("node:module").syncBuiltinESMExports();
}
