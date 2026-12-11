/**
 * Checks posting a league's results to its Discord webhook (src/lib/net/discord-webhook.ts): only a Discord webhook
 * link is taken, nobody is pinged, the file is attached, and Discord's answers are told apart (a deleted webhook, a
 * rate limit, a forum channel, no connection). Discord itself is never called.
 * Run: npx tsx scripts/verify/verify-discord-webhook.ts
 */
import { cleanWebhookUrl, postToDiscord, webhookHint, type DiscordPost } from "../../src/lib/net/discord-webhook";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

const TOKEN = "Abc_def-123456789012345678901234567890123456789012345678901234567890";
const HOOK = `https://discord.com/api/webhooks/123456789012345678/${TOKEN}`;

console.log("The webhook link");
{
  check("a webhook link is taken", cleanWebhookUrl(HOOK) === HOOK);
  check("spaces, a slash and a query are tidied", cleanWebhookUrl(`  ${HOOK}/?wait=true `) === HOOK);
  check("the other Discord hosts and an API version", [
    `https://discordapp.com/api/webhooks/123456789012345678/${TOKEN}`,
    `https://canary.discord.com/api/webhooks/123456789012345678/${TOKEN}`,
    `https://ptb.discord.com/api/v10/webhooks/123456789012345678/${TOKEN}`,
  ].every((u) => cleanWebhookUrl(u) === u));
  check("nothing else", [
    HOOK.replace("https:", "http:"),
    HOOK.replace("discord.com", "discord.com.example.org"),
    HOOK.replace("discord.com", "example.org"),
    `${HOOK}/messages/1`,
    "https://discord.com/api/webhooks/123/abc",
    "javascript:alert(1)",
    "",
  ].every((u) => cleanWebhookUrl(u) === null));
  const hint = webhookHint(HOOK);
  check("the hint doesn't show the token", hint.length < 20 && !hint.includes(TOKEN.slice(4, 12)), hint);
}

type Sent = { url: string; payload: Record<string, unknown>; file: File | null };
function fakeDiscord(answers: { status: number; body?: unknown; headers?: Record<string, string> }[] | "offline") {
  const sent: Sent[] = [];
  const impl = async (url: string, init: { method: string; body: FormData }) => {
    if (answers === "offline") throw new TypeError("Failed to fetch");
    sent.push({ url, payload: JSON.parse(String(init.body.get("payload_json"))), file: init.body.get("files[0]") as File | null });
    const a = answers[Math.min(sent.length - 1, answers.length - 1)];
    return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: { get: (n: string) => a.headers?.[n] ?? null }, json: async () => a.body ?? {} };
  };
  return { impl, sent };
}
const post: DiscordPost = { content: "**Race results: Spa**\n```\nP1  @everyone\n```", threadName: "Race results: Spa", file: { name: "results.json", text: '{"a":1}', type: "application/json" } };

void (async () => {
  console.log("Posting");
  const ok = fakeDiscord([{ status: 200, body: { id: "1" } }]);
  const r = await postToDiscord(HOOK, post, ok.impl);
  const p = ok.sent[0]?.payload;
  check("posted, waiting for Discord's answer", r.ok && ok.sent.length === 1 && ok.sent[0].url === `${HOOK}?wait=true`);
  check("nobody is pinged", JSON.stringify(p?.allowed_mentions) === '{"parse":[]}' && p?.content === post.content);
  check("the file is attached under its name", ok.sent[0].file?.name === "results.json" && (await ok.sent[0].file?.text()) === '{"a":1}' && JSON.stringify(p?.attachments) === '[{"id":0,"filename":"results.json"}]');
  check("no thread outside a forum", !("thread_name" in (p ?? {})));

  const bad = fakeDiscord([{ status: 200 }]);
  check("a link that isn't a webhook is never called", (await postToDiscord("https://example.org/hook", post, bad.impl)).ok === false && bad.sent.length === 0);

  const gone = await postToDiscord(HOOK, post, fakeDiscord([{ status: 404, body: { message: "Unknown Webhook", code: 10015 } }]).impl);
  check("a deleted webhook", !gone.ok && gone.reason === "unknown_webhook");
  const rate = await postToDiscord(HOOK, post, fakeDiscord([{ status: 429, body: { retry_after: 2.4 } }]).impl);
  check("a rate limit says how long", !rate.ok && rate.reason === "rate_limited" && rate.retryS === 3, JSON.stringify(rate));
  const rateHeader = await postToDiscord(HOOK, post, fakeDiscord([{ status: 429, headers: { "Retry-After": "7" } }]).impl);
  check("or from its header", !rateHeader.ok && rateHeader.reason === "rate_limited" && rateHeader.retryS === 7);

  const forum = fakeDiscord([{ status: 400, body: { code: 220001 } }, { status: 200 }]);
  const inForum = await postToDiscord(HOOK, post, forum.impl);
  check("a forum channel: posted again as a new thread", inForum.ok && forum.sent.length === 2 && forum.sent[1].payload.thread_name === "Race results: Spa");

  const refused = await postToDiscord(HOOK, post, fakeDiscord([{ status: 400, body: { code: 50006 } }]).impl);
  check("anything else is refused with its status", !refused.ok && refused.reason === "refused" && refused.status === 400);
  const offline = await postToDiscord(HOOK, post, fakeDiscord("offline").impl);
  check("no connection", !offline.ok && offline.reason === "network");
  console.log(`\n${passed} checks passed`);
})();
