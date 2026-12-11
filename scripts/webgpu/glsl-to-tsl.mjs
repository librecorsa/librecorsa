#!/usr/bin/env node
/**
 * A porting aid for the GLSL patches (src/lib/render/node-patches.ts): runs three's GLSL-to-TSL transpiler (the
 * webgpu_tsl_transpiler example's GLSLDecoder + TSLEncoder) on a GLSL snippet and prints a TSL draft. The draft is a
 * starting point, not a port: the uniforms become TSL uniforms that still need to read the shared `{ value }` objects
 * (`reference("value", type, obj)`), and three's own chunks (`#include <...>`) have node equivalents (`colorNode`,
 * `normalNode`, ...) to hook instead.
 *
 *   node scripts/webgpu/glsl-to-tsl.mjs <snippet.glsl>        # or "-" for stdin
 *   node scripts/webgpu/glsl-to-tsl.mjs --raw <file.glsl>     # no clean-up: the file must be whole GLSL
 *
 * Clean-up before transpiling (off with --raw), as patch snippets are pieces of three's shaders:
 *   - `#include <...>` lines become comments (the transpiler knows no includes)
 *   - `#ifdef` / `#ifndef` / `#if` / `#else` / `#endif` / `#pragma` / `#extension` / `#version` lines become comments;
 *     both branches stay (choose one in the draft); `#define NAME value` becomes a const
 *   - a snippet without any function (bare statements, as replaced into `main()`) has its statements wrapped in
 *     `void main() { }` (a scope block round them is dropped: the decoder takes none); its declarations (uniform,
 *     varying, attribute, const) stay outside
 */
import { readFileSync } from "node:fs";
import GLSLDecoder from "three/examples/jsm/transpiler/GLSLDecoder.js";
import TSLEncoder from "three/examples/jsm/transpiler/TSLEncoder.js";
import Transpiler from "three/examples/jsm/transpiler/Transpiler.js";

const args = process.argv.slice(2);
const raw = args.includes("--raw");
const file = args.find((a) => a !== "--raw");
if (!file) {
  console.error("usage: node scripts/webgpu/glsl-to-tsl.mjs [--raw] <snippet.glsl | ->");
  process.exit(2);
}
const source = readFileSync(file === "-" ? 0 : file, "utf8");

/** Patch snippet → whole GLSL the decoder takes */
function cleanUp(glsl) {
  const out = [];
  for (const line of glsl.split("\n")) {
    const t = line.trim();
    const define = t.match(/^#define\s+(\w+)\s+(.+)$/);
    if (define) {
      const value = define[2].trim();
      const type = /^-?\d+$/.test(value) ? "int" : /^-?[\d.]+(e-?\d+)?$/i.test(value) ? "float" : null;
      out.push(type ? `const ${type} ${define[1]} = ${value};` : `// ${t}`);
    } else if (t.startsWith("#")) {
      out.push(`// ${t}`);
    } else {
      out.push(line);
    }
  }
  const text = out.join("\n");
  // A function definition: a type, a name, a parameter list and a body
  if (/^\s*(?!else\b)\w+\s+\w+\s*\([^;{}]*\)\s*\{/m.test(text)) return text;
  const isDecl = (line) => /^\s*(uniform|varying|attribute|const|precision)\b/.test(line);
  const decls = out.filter(isDecl);
  let body = out.filter((line) => !isDecl(line));
  // A snippet in its own scope block ({ ... }, so its names stay local): the decoder takes no bare blocks
  const code = body.map((l) => l.trim()).filter(Boolean);
  if (code[0] === "{" && code[code.length - 1] === "}") {
    const first = body.findIndex((l) => l.trim() === "{");
    const last = body.map((l) => l.trim()).lastIndexOf("}");
    body = body.slice(first + 1, last);
  }
  return [...decls, "void main() {", ...body, "}"].join("\n");
}

const glsl = raw ? source : cleanUp(source);
let tsl;
try {
  tsl = new Transpiler(new GLSLDecoder(), new TSLEncoder()).parse(glsl);
} catch (reason) {
  console.error(`The transpiler could not read it: ${reason?.message ?? reason}`);
  console.error("What it was given (after the clean-up; --raw skips it):\n");
  console.error(glsl);
  process.exit(1);
}
console.log(tsl);
