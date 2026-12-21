/**
 * The Discord Activity check (src/lib/discord/activity.ts), without a browser:
 *
 *   npx tsx src/lib/discord/activity-test.ts
 *
 *  1. Launch parameters: all three needed, `platform` desktop or mobile only
 *  2. The page's host: only this application's discordsays.com host, whatever the parameters say
 *  3. The frames around it: Discord's client or the same host pass; another site, or a page that lists a foreign
 *     frame anywhere in the chain, is refused; without a list (Firefox) the referrer decides
 *  4. The room code: six room letters, the same for the same instance, different for others, a valid custom code
 *  5. The embed gate: a foreign frame of the Activity's host with fake parameters stays a foreign frame
 */
import { CUSTOM_ROOM_CODE_RE } from "../net/room-key";
import { isForeignEmbed } from "../embed";
import { checkDiscordActivity, DISCORD_ACTIVITY_HOST, DISCORD_APP_ID, discordRoomCode, parseDiscordLaunch, type ActivityContext } from "./activity";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

const HOST = `https://${DISCORD_ACTIVITY_HOST}`;
const LAUNCH = "?instance_id=i-1234567890-gc-111-222&location_id=gc-111-222&launch_id=abc&referrer_id=0&custom_id=&frame_id=f-9876&platform=desktop&guild_id=111&channel_id=222";

const ctx = (over: Partial<ActivityContext> = {}): ActivityContext => ({
  origin: HOST,
  hostname: DISCORD_ACTIVITY_HOST,
  search: LAUNCH,
  framed: true,
  ancestorOrigins: ["https://discord.com"],
  referrer: "https://discord.com/",
  ...over,
});

function launchParams() {
  const all = parseDiscordLaunch(LAUNCH);
  check("all three parameters: a launch", all?.frameId === "f-9876" && all.instanceId === "i-1234567890-gc-111-222" && all.platform === "desktop" && all.query === LAUNCH, JSON.stringify(all));
  check("mobile is a platform", parseDiscordLaunch("?frame_id=a&instance_id=b&platform=mobile")?.platform === "mobile");
  check("no frame_id: none", parseDiscordLaunch("?instance_id=b&platform=desktop") === null);
  check("no instance_id: none", parseDiscordLaunch("?frame_id=a&platform=desktop") === null);
  check("no platform: none", parseDiscordLaunch("?frame_id=a&instance_id=b") === null);
  check("another platform: none", parseDiscordLaunch("?frame_id=a&instance_id=b&platform=console") === null);
  check("blank values: none", parseDiscordLaunch("?frame_id=%20&instance_id=b&platform=desktop") === null);
}

function hosts() {
  const own = checkDiscordActivity(ctx());
  check("the Activity: Discord's client around this application's host", own.kind === "activity" && own.parent === "https://discord.com", JSON.stringify(own));
  check("the host in capitals still reads as it", checkDiscordActivity(ctx({ hostname: DISCORD_ACTIVITY_HOST.toUpperCase() })).kind === "activity");
  check("librecorsa.org with the parameters: an ordinary page", checkDiscordActivity(ctx({ origin: "https://librecorsa.org", hostname: "librecorsa.org" })).kind === "none");
  check("the desktop app: an ordinary page", checkDiscordActivity(ctx({ origin: "http://127.0.0.1:47826", hostname: "127.0.0.1", framed: false })).kind === "none");
  check("another application's Activity: an ordinary page", checkDiscordActivity(ctx({ hostname: "1234567890.discordsays.com" })).kind === "none");
  check("a look-alike host: an ordinary page", checkDiscordActivity(ctx({ hostname: `${DISCORD_APP_ID}.discordsays.com.evil.example` })).kind === "none");
  check("the host without parameters: an ordinary page", checkDiscordActivity(ctx({ search: "" })).kind === "none");
  const alone = checkDiscordActivity(ctx({ framed: false, ancestorOrigins: [] }));
  check("not framed (a phone client's own view): the Activity", alone.kind === "activity" && alone.parent === null);
}

function frames() {
  for (const origin of ["https://ptb.discord.com", "https://canary.discord.com", "https://discordapp.com"]) {
    check(`framed by ${origin}`, checkDiscordActivity(ctx({ ancestorOrigins: [origin] })).kind === "activity");
  }
  const nested = checkDiscordActivity(ctx({ ancestorOrigins: [HOST, "https://discord.com"] }));
  check("Discord's own frame of the same host inside the client: the SDK talks to the nearest", nested.kind === "activity" && nested.parent === HOST, JSON.stringify(nested));
  const foreign = checkDiscordActivity(ctx({ ancestorOrigins: ["https://evil.example"] }));
  check("another site's frame: refused, with what was seen", foreign.kind === "refused" && foreign.seen.join() === "https://evil.example", JSON.stringify(foreign));
  check("Discord inside another site's frame: refused", checkDiscordActivity(ctx({ ancestorOrigins: ["https://discord.com", "https://evil.example"] })).kind === "refused");
  check("http discord.com: refused", checkDiscordActivity(ctx({ ancestorOrigins: ["http://discord.com"] })).kind === "refused");
  check("a discord.com look-alike: refused", checkDiscordActivity(ctx({ ancestorOrigins: ["https://discord.com.evil.example"] })).kind === "refused");
  check("an opaque ancestor: refused", checkDiscordActivity(ctx({ ancestorOrigins: ["null"] })).kind === "refused");
  const byReferrer = checkDiscordActivity(ctx({ ancestorOrigins: null, referrer: "https://discord.com/channels/111/222" }));
  check("no list, Discord's referrer: the Activity, talking to it", byReferrer.kind === "activity" && byReferrer.parent === "https://discord.com", JSON.stringify(byReferrer));
  const forwarded = checkDiscordActivity(ctx({ ancestorOrigins: null, referrer: `${HOST}/?frame_id=f` }));
  check("no list, forwarded from the root page: the Activity, parent unknown", forwarded.kind === "activity" && forwarded.parent === null, JSON.stringify(forwarded));
  check("no list, another site's referrer: refused", checkDiscordActivity(ctx({ ancestorOrigins: null, referrer: "https://evil.example/page" })).kind === "refused");
  const hidden = checkDiscordActivity(ctx({ ancestorOrigins: null, referrer: "" }));
  check("no list, no referrer: refused", hidden.kind === "refused" && hidden.seen.join() === "(no referrer)", JSON.stringify(hidden));
  check("an empty list counts as none: the referrer decides", checkDiscordActivity(ctx({ ancestorOrigins: [], referrer: "https://evil.example/" })).kind === "refused");
}

function roomCodes() {
  const a = discordRoomCode("i-1234567890-gc-111-222");
  check("six room letters, a valid custom code", /^[A-HJ-NP-Z2-9]{6}$/.test(a) && CUSTOM_ROOM_CODE_RE.test(a), a);
  check("the same instance, the same room", discordRoomCode("i-1234567890-gc-111-222") === a);
  const many = new Set<string>();
  for (let i = 0; i < 2000; i++) many.add(discordRoomCode(`i-${1_700_000_000_000 + i}-gc-111-222`));
  check("2000 instances, 2000 rooms", many.size === 2000, String(many.size));
  check("one character apart, another room", discordRoomCode("i-1234567890-gc-111-223") !== a);
}

function embedGate() {
  // isForeignEmbed alone (what inForeignEmbed falls back to when the Activity check says no)
  check("the gate: a foreign frame of the Activity's host is foreign", isForeignEmbed({ framed: true, origin: HOST, hostname: DISCORD_ACTIVITY_HOST, ancestorOrigins: ["https://evil.example"] }));
  check("the gate: Discord's frame is foreign to the plain rule (the Activity check lets it through)", isForeignEmbed({ framed: true, origin: HOST, hostname: DISCORD_ACTIVITY_HOST, ancestorOrigins: ["https://discord.com"] }));
}

launchParams();
hosts();
frames();
roomCodes();
embedGate();

console.log(`\n${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
