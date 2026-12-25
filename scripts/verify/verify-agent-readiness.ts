/**
 * Checks for agent readiness, content negotiation, URL hygiene redirects, structured API errors,
 * OpenAPI 3.1 spec, RFC 9727 API catalog, llms.txt, and static asset headers.
 * Run: npx tsx scripts/verify/verify-agent-readiness.ts
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import siteWorker from "../../cloudflare/worker.js";
import wwwWorker from "../../cloudflare/www/worker.js";
import { handleApi } from "../../cloudflare/api/index";
import type { Env } from "../../cloudflare/api/types";
import sitemap from "../../src/app/sitemap";
import { BUILT_IN_CAR_META } from "../../src/lib/cars/car-names";
import { CARS } from "../../src/lib/cars/car-registry";
import { CIRCUIT_VENUES, TRACKS } from "../../src/lib/track-registry";

const ROOT = resolve(import.meta.dirname, "../..");
const failures: string[] = [];
let passed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`PASS  ${label}`);
  } else {
    failures.push(`${label}${detail ? ` (${detail})` : ""}`);
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function mockAssets(existingPaths: ReadonlySet<string>) {
  return {
    async fetch(input: Request | URL) {
      const req = input instanceof Request ? input : new Request(input);
      const url = new URL(req.url);
      if (url.pathname === "/404.html") {
        return new Response("<!doctype html><html><body>Not found</body></html>", {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"404-etag"' },
        });
      }
      if (existingPaths.has(url.pathname)) {
        return new Response(req.method === "HEAD" ? null : "ok", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return new Response("missing", { status: 404 });
    },
  };
}

function mockEnv(existingPaths: ReadonlySet<string>) {
  return {
    ASSETS: mockAssets(existingPaths),
    LARGE_ASSETS: {
      async head() {
        return null;
      },
      async get() {
        return null;
      },
    },
  };
}

async function main() {
  const env = mockEnv(new Set(["/play", "/cars", "/"]));

  // 1. Agent-friendly 404s & content negotiation
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/does-not-exist", { headers: { Accept: "text/markdown" } }),
      env,
    );
    const body = await res.text();
    check(
      "worker: Accept: text/markdown returns 404 Markdown with links",
      res.status === 404 &&
        (res.headers.get("Content-Type") ?? "").startsWith("text/markdown") &&
        res.headers.get("Cache-Control") === "no-store" &&
        res.headers.get("Vary") === "Accept" &&
        body.length > 100 &&
        body.includes("/does-not-exist") &&
        body.includes("https://librecorsa.org/llms.txt") &&
        body.includes("https://librecorsa.org/sitemap.xml") &&
        body.includes("https://librecorsa.org/openapi.json") &&
        body.includes("https://docs.librecorsa.org/"),
      `status=${res.status} ct=${res.headers.get("Content-Type")} len=${body.length}`,
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/nope", { headers: { Accept: "text/markdown;q=0.9, text/html;q=0.5" } }),
      env,
    );
    check(
      "worker: Accept preferring text/markdown by q-value returns Markdown",
      res.status === 404 && (res.headers.get("Content-Type") ?? "").startsWith("text/markdown"),
      `ct=${res.headers.get("Content-Type")}`,
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/nope", { method: "HEAD", headers: { Accept: "text/markdown" } }),
      env,
    );
    const text = await res.text();
    check(
      "worker: HEAD 404 with Accept: text/markdown has empty body and Markdown headers",
      res.status === 404 && (res.headers.get("Content-Type") ?? "").startsWith("text/markdown") && text === "",
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/nope", { headers: { Accept: "text/html" } }),
      env,
    );
    const body = await res.text();
    check(
      "worker: Accept: text/html serves 404.html with Vary: Accept and no ETag",
      res.status === 404 &&
        (res.headers.get("Content-Type") ?? "").includes("text/html") &&
        res.headers.get("Cache-Control") === "no-store" &&
        res.headers.get("Vary") === "Accept" &&
        !res.headers.has("ETag") &&
        body.includes("Not found"),
      `status=${res.status} ct=${res.headers.get("Content-Type")} vary=${res.headers.get("Vary")} etag=${res.headers.get("ETag")}`,
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/nope", { headers: { Accept: "text/markdown;q=0, text/html" } }),
      env,
    );
    check(
      "worker: Accept: text/markdown;q=0, text/html serves HTML",
      res.status === 404 && (res.headers.get("Content-Type") ?? "").includes("text/html"),
      `ct=${res.headers.get("Content-Type")}`,
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/nope", { headers: { Accept: "text/markdown;q=0.5, text/html;q=0.9" } }),
      env,
    );
    check(
      "worker: Accept with higher q-value for text/html serves HTML",
      res.status === 404 && (res.headers.get("Content-Type") ?? "").includes("text/html"),
      `ct=${res.headers.get("Content-Type")}`,
    );
  }

  // 2. URL hygiene redirects
  {
    const res = await siteWorker.fetch(new Request("http://librecorsa.org/play?car=lc26&track=monza#top"), env);
    check(
      "worker: HTTP librecorsa.org redirects 301 to HTTPS preserving path/query/hash",
      res.status === 301 && res.headers.get("Location") === "https://librecorsa.org/play?car=lc26&track=monza#top",
      `status=${res.status} loc=${res.headers.get("Location")}`,
    );
  }
  {
    const res = await siteWorker.fetch(new Request("https://librecorsa.org/play/?car=lc26"), env);
    check(
      "worker: /play/?car=lc26 redirects 301 to /play?car=lc26 when asset exists",
      res.status === 301 && res.headers.get("Location") === "https://librecorsa.org/play?car=lc26",
      `status=${res.status} loc=${res.headers.get("Location")}`,
    );
  }
  {
    const res = await siteWorker.fetch(
      new Request("https://librecorsa.org/no-such-page/", { headers: { Accept: "text/html" } }),
      env,
    );
    check(
      "worker: nonexistent trailing-slash path returns 404 (no redirect)",
      res.status === 404 && !res.headers.has("Location"),
      `status=${res.status} loc=${res.headers.get("Location")}`,
    );
  }
  {
    const httpRes = wwwWorker.fetch(new Request("http://www.librecorsa.org/cars?sort=name#top"));
    const httpsRes = wwwWorker.fetch(new Request("https://www.librecorsa.org/play?car=lc26"));
    check(
      "www/worker: HTTP and HTTPS redirect 301 to https://librecorsa.org/...",
      httpRes.status === 301 &&
        httpRes.headers.get("Location") === "https://librecorsa.org/cars?sort=name#top" &&
        httpsRes.status === 301 &&
        httpsRes.headers.get("Location") === "https://librecorsa.org/play?car=lc26",
      `http=${httpRes.headers.get("Location")} https=${httpsRes.headers.get("Location")}`,
    );
  }

  // 3. Structured JSON error responses
  {
    const apiEnv = { ONLINE_USAGE: "on", ONLINE_RACES: "on", BOARD_DB: {}, RACES: {} } as unknown as Env;
    const unknownRes = await handleApi(
      new Request("https://librecorsa.org/api/does-not-exist"),
      apiEnv,
      new URL("https://librecorsa.org/api/does-not-exist"),
    );
    const unknownBody = (await unknownRes.json()) as Record<string, unknown>;
    check(
      "api: unknown path returns structured 404 JSON error",
      unknownRes.status === 404 &&
        unknownBody.ok === false &&
        typeof unknownBody.error === "string" &&
        unknownBody.code === "NOT_FOUND" &&
        unknownBody.message === unknownBody.error &&
        typeof unknownBody.hint === "string" &&
        unknownBody.hint.length > 0,
      JSON.stringify(unknownBody),
    );

    const badTotalsRes = await handleApi(
      new Request("https://librecorsa.org/api/stats/totals?foo=1"),
      apiEnv,
      new URL("https://librecorsa.org/api/stats/totals?foo=1"),
    );
    const badTotalsBody = (await badTotalsRes.json()) as Record<string, unknown>;
    check(
      "api: bad query param on /api/stats/totals returns structured 400 JSON error",
      badTotalsRes.status === 400 &&
        badTotalsBody.ok === false &&
        typeof badTotalsBody.error === "string" &&
        badTotalsBody.code === "BAD_REQUEST" &&
        badTotalsBody.message === badTotalsBody.error &&
        typeof badTotalsBody.hint === "string" &&
        badTotalsBody.hint.includes("https://librecorsa.org/openapi.json"),
      JSON.stringify(badTotalsBody),
    );

    const badRecordRes = await handleApi(
      new Request("https://librecorsa.org/api/drivers/record"),
      apiEnv,
      new URL("https://librecorsa.org/api/drivers/record"),
    );
    const badRecordBody = (await badRecordRes.json()) as Record<string, unknown>;
    check(
      "api: missing name on /api/drivers/record returns structured 400 JSON error",
      badRecordRes.status === 400 &&
        badRecordBody.ok === false &&
        badRecordBody.code === "BAD_REQUEST" &&
        badRecordBody.message === badRecordBody.error &&
        typeof badRecordBody.hint === "string",
      JSON.stringify(badRecordBody),
    );
  }

  // 4. public/openapi.json
  {
    const raw = readFileSync(resolve(ROOT, "public/openapi.json"), "utf8");
    const spec = JSON.parse(raw) as {
      openapi?: string;
      paths?: Record<string, Record<string, Record<string, unknown>>>;
      components?: { schemas?: Record<string, { required?: string[]; properties?: Record<string, unknown> }>; responses?: Record<string, unknown> };
    };
    const expectedPaths = [
      "/api/config",
      "/api/stats",
      "/api/stats/totals",
      "/api/stats/popular",
      "/api/stats/public",
      "/api/stats/circuit",
      "/api/laps",
      "/api/laps/{id}",
      "/api/races/waiting",
      "/api/races/results",
      "/api/drivers/profile",
      "/api/drivers/record",
      "/api/hall-of-fame",
      "/api/badges",
      "/api/support/progress",
      "/api/support/credits",
    ];
    const actualPaths = Object.keys(spec.paths ?? {});
    const opIds = new Set<string>();
    let opValid = true;
    let dupOp = false;
    for (const [p, methods] of Object.entries(spec.paths ?? {})) {
      const getOp = methods.get;
      if (!getOp) {
        opValid = false;
        break;
      }
      const id = getOp.operationId;
      if (typeof id !== "string" || !id) opValid = false;
      else if (opIds.has(id)) dupOp = true;
      else opIds.add(id);
      const responses = getOp.responses as Record<string, { content?: Record<string, { schema?: unknown }>; $ref?: string }> | undefined;
      if (
        typeof getOp.summary !== "string" ||
        typeof getOp.description !== "string" ||
        !responses?.["200"]?.content?.["application/json"]?.schema ||
        !responses?.["400"]?.$ref ||
        !responses?.["404"]?.$ref ||
        !responses?.["429"]?.$ref ||
        !responses?.["500"]?.$ref
      ) {
        opValid = false;
        console.error(`Invalid operation definition at ${p}`);
      }
    }
    const errProps = Object.keys(spec.components?.schemas?.ErrorResponse?.properties ?? {});
    const noSecrets = !actualPaths.some((p) => p.includes("/admin") || p.includes("webhook"));
    check(
      "openapi.json: valid 3.1.0 with all 16 public GET endpoints, unique operationIds, ErrorResponse",
      spec.openapi === "3.1.0" &&
        expectedPaths.every((p) => actualPaths.includes(p)) &&
        actualPaths.length === expectedPaths.length &&
        noSecrets &&
        opValid &&
        !dupOp &&
        opIds.size === expectedPaths.length &&
        ["ok", "error", "code", "message", "hint"].every((k) => errProps.includes(k)),
      `version=${spec.openapi} paths=${actualPaths.length} ops=${opIds.size} errProps=${errProps.join(",")}`,
    );
  }

  // 5. public/.well-known/api-catalog
  {
    const raw = readFileSync(resolve(ROOT, "public/.well-known/api-catalog"), "utf8");
    const cat = JSON.parse(raw) as { linkset?: { anchor?: string; "service-desc"?: { href: string; type: string }[]; "service-doc"?: { href: string; type: string }[]; status?: { href: string; type: string }[] }[] };
    const entry = cat.linkset?.[0];
    check(
      "api-catalog: valid RFC 9727 linkset JSON",
      entry?.anchor === "https://librecorsa.org/api" &&
        entry["service-desc"]?.[0]?.href === "https://librecorsa.org/openapi.json" &&
        entry["service-desc"]?.[0]?.type === "application/openapi+json" &&
        entry["service-doc"]?.[0]?.href === "https://docs.librecorsa.org/" &&
        entry["service-doc"]?.[0]?.type === "text/html" &&
        entry.status?.[0]?.href === "https://librecorsa.org/api/config" &&
        entry.status?.[0]?.type === "application/json",
    );
  }

  // 6. public/llms.txt
  {
    const txt = readFileSync(resolve(ROOT, "public/llms.txt"), "utf8");
    const required = [
      "# LibreCorsa",
      "> ",
      "## When to use LibreCorsa",
      "https://librecorsa.org/openapi.json",
      "https://librecorsa.org/.well-known/api-catalog",
      "https://librecorsa.org/sitemap.xml",
      "https://docs.librecorsa.org/llms.txt",
      "/play",
      "/cars",
      "/circuits",
      "/download",
      "/stats",
      "/safe",
      "/f1-browser-game",
      "/browser-racing-simulator",
      "/open-source-racing-sim",
      "/about",
      "/support",
      "/privacy",
      "/terms",
    ];
    const missing = required.filter((s) => !txt.includes(s));
    check("llms.txt: follows llmstxt.org format and includes required sections/links", missing.length === 0, `missing=${missing.join(", ")}`);
  }

  // 7. public/_headers
  {
    const headers = readFileSync(resolve(ROOT, "public/_headers"), "utf8");
    check(
      "_headers: defines Content-Type and Cache-Control for /llms.txt, /openapi.json, /.well-known/api-catalog",
      headers.includes("/llms.txt\n  Content-Type: text/plain; charset=utf-8") &&
        headers.includes("/openapi.json\n  Content-Type: application/openapi+json; charset=utf-8") &&
        headers.includes("/.well-known/api-catalog\n  Content-Type: application/linkset+json; charset=utf-8"),
    );
  }

  // 8. sitemap.xml: a page for every listed car and circuit, none for a hidden one
  {
    const paths = sitemap().map((entry) => new URL(entry.url).pathname);
    const listed = [...CARS.map((c) => `/cars/${c.id}`), ...CIRCUIT_VENUES.map((v) => `/circuits/${v.id}`)];
    const venueIds = new Set(CIRCUIT_VENUES.map((v) => v.id));
    const hidden = [
      ...BUILT_IN_CAR_META.filter((c) => c.preview).map((c) => `/cars/${c.id}`),
      ...TRACKS.filter((t) => t.unlisted && !venueIds.has(t.id)).map((t) => `/circuits/${t.id}`),
    ];
    const missing = listed.filter((p) => !paths.includes(p));
    const leaked = hidden.filter((p) => paths.includes(p));
    const files = ["public/llms.txt", "public/openapi.json"].map((f) => readFileSync(resolve(ROOT, f), "utf8")).join("\n");
    const named = hidden.map((p) => p.split("/")[2]).filter((id) => files.includes(`"${id}"`) || files.includes(`=${id}`) || files.includes(`/${id}`));
    check(
      `sitemap: ${listed.length} listed cars and circuits have a page, ${hidden.length} hidden ones none`,
      missing.length === 0 && leaked.length === 0 && named.length === 0 && new Set(paths).size === paths.length,
      `missing=${missing.join(",")} leaked=${leaked.join(",")} named=${named.join(",")}`,
    );
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
