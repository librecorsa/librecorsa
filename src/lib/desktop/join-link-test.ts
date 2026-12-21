/**
 * What the game does with a room a `librecorsa://join/<code>` link asks to join (desktop/join-link.ts), headless:
 *
 *   npx tsx src/lib/desktop/join-link-test.ts
 *
 *  1. On the title, out of any room: joined at once where a `?room=` invite would be, else the Multiplayer panel opens
 *  2. Driving, in a replay, on the career screen, in a room or a race entry: it waits
 *  3. A link that waited only opens the panel, never joins by itself
 */
import { inviteJoinsAtOnce } from "@/lib/net/invite-join";
import { joinLinkAct, type JoinLinkView } from "./join-link";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) return;
  failures++;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const view = (over: Partial<JoinLinkView>): JoinLinkView => ({ onTitle: true, inRoom: false, held: false, joinsAtOnce: true, ...over });

// 1. On the title, out of any room
check("a named driver joins at once", joinLinkAct(view({})) === "join");
check("a driver to be asked for a name gets the panel", joinLinkAct(view({ joinsAtOnce: false })) === "panel");
for (const askName of [false, true]) {
  for (const streamer of [false, true]) {
    for (const broadcast of [false, true]) {
      const once = inviteJoinsAtOnce({ askName, streamer, broadcast });
      const act = joinLinkAct(view({ joinsAtOnce: once }));
      check(`as an invite would (askName ${askName}, streamer ${streamer}, broadcast ${broadcast})`, act === (once ? "join" : "panel"), act);
    }
  }
}

// 2. Anywhere else it waits
check("driving: waits", joinLinkAct(view({ onTitle: false })) === "wait");
check("in a room on the title: waits", joinLinkAct(view({ inRoom: true })) === "wait");
check("driving in a room: waits", joinLinkAct(view({ onTitle: false, inRoom: true })) === "wait");
check("a held link still waits while driving", joinLinkAct(view({ onTitle: false, held: true })) === "wait");

// 3. A link that waited opens the panel only
check("held, back on the title: the panel", joinLinkAct(view({ held: true })) === "panel");
check("held, asked for a name: the panel", joinLinkAct(view({ held: true, joinsAtOnce: false })) === "panel");

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
