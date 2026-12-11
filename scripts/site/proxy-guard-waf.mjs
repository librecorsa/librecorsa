/**
 * The WAF custom rule on librecorsa.org that refuses the hosted cars and circuits to proxies and to other sites' pages.
 * The rule and its reasons are in cloudflare/proxy-guard.js, which the Worker applies too; Cloudflare runs this one
 * before the Worker and its cache, so it also covers the files the edge already keeps.
 *
 *   npm run proxy-guard-waf                  print the rule's expression, to paste in the dashboard
 *   npm run proxy-guard-waf -- --check       compare it with the rule on the zone
 *   npm run proxy-guard-waf -- --apply       add the rule to the zone, or bring it up to date
 *   npm run proxy-guard-waf -- --remove      take it off the zone (the Worker's half stays until a deploy without it)
 *
 * --check, --apply and --remove read CLOUDFLARE_API_TOKEN: an API token with Zone > Zone WAF > Edit (Read is enough for --check)
 * on librecorsa.org. wrangler's own login can't do it, as its scopes leave out the WAF. CLOUDFLARE_ZONE_ID overrides
 * the zone (librecorsa.org's, as ANALYTICS_ZONE_ID in wrangler.jsonc).
 *
 * By hand instead: librecorsa.org > Security > WAF > Custom rules > Create rule, "Edit expression", paste what this
 * prints, action Block, Deploy. After a change to cloudflare/proxy-guard.js, run --apply again (or paste again).
 */
import { wafExpression } from "../../cloudflare/proxy-guard.js";

const ZONE_ID = process.env.CLOUDFLARE_ZONE_ID || "419e313480b2e43867440fdad85d0704";
const PHASE = "http_request_firewall_custom";
const API = "https://api.cloudflare.com/client/v4";

const RULE = {
  ref: "librecorsa-hosted-proxy-guard",
  description: "Hosted cars and circuits: refuse proxies and other sites' pages (cloudflare/proxy-guard.js)",
  expression: wafExpression(),
  action: "block",
  enabled: true,
};

const mode = process.argv[2] ?? "";
if (!["", "--check", "--apply", "--remove"].includes(mode)) {
  console.error("usage: npm run proxy-guard-waf [-- --check | --apply | --remove]");
  process.exit(2);
}

if (!mode) {
  console.log(RULE.expression);
  console.error(`\n${RULE.expression.length} characters (a custom rule takes up to 4,096). Action: Block.`);
  process.exit(0);
}

const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) {
  console.error("CLOUDFLARE_API_TOKEN is not set: it needs Zone WAF Edit (or Read, for --check) on librecorsa.org.");
  process.exit(2);
}

/** A Cloudflare API call; the parsed result, or null for a 404 when allowed */
async function api(method, path, body, { allow404 = false } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404 && allow404) return null;
  if (!res.ok || data.success === false) {
    const errors = (data.errors ?? []).map((e) => `${e.code}: ${e.message}`).join("; ") || res.statusText;
    throw new Error(`${method} ${path}: ${res.status} ${errors}`);
  }
  return data.result;
}

const sameRule = (live) =>
  live.expression === RULE.expression &&
  live.action === RULE.action &&
  live.enabled === RULE.enabled &&
  live.description === RULE.description;

const entrypoint = `/zones/${ZONE_ID}/rulesets/phases/${PHASE}/entrypoint`;
try {
  const ruleset = await api("GET", entrypoint, undefined, { allow404: true });
  const live = ruleset?.rules?.find((rule) => rule.ref === RULE.ref);

  if (mode === "--check") {
    if (!live) console.log("Not on the zone: run with --apply, or paste the rule in the dashboard.");
    else if (sameRule(live)) console.log(`Up to date (rule ${live.id}, last changed ${live.last_updated}).`);
    else console.log(`On the zone but different from cloudflare/proxy-guard.js (rule ${live.id}): run with --apply.`);
    process.exit(live && sameRule(live) ? 0 : 1);
  }

  if (mode === "--remove") {
    if (!live) console.log("Not on the zone: nothing to remove.");
    else {
      await api("DELETE", `/zones/${ZONE_ID}/rulesets/${ruleset.id}/rules/${live.id}`);
      console.log(`Removed rule ${live.id}.`);
    }
  } else if (live && sameRule(live)) {
    console.log(`Already up to date (rule ${live.id}).`);
  } else if (live) {
    await api("PATCH", `/zones/${ZONE_ID}/rulesets/${ruleset.id}/rules/${live.id}`, RULE);
    console.log(`Updated rule ${live.id}.`);
  } else if (ruleset) {
    // Added after the zone's other custom rules, so a rule that skips or allows something still comes first
    const updated = await api("POST", `/zones/${ZONE_ID}/rulesets/${ruleset.id}/rules`, RULE);
    const added = updated.rules.find((rule) => rule.ref === RULE.ref);
    console.log(`Added rule ${added?.id} to the zone's custom rules (${updated.rules.length} in all).`);
  } else {
    const created = await api("PUT", entrypoint, { rules: [RULE] });
    console.log(`Created the zone's custom rules with this one (rule ${created.rules[0]?.id}).`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
