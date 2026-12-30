/**
 * A room race's contact rules as V4 takes them (npx tsx src/lib/sim/v4-room-rules-test.ts, v4-room-rules.ts), read as
 * crates/lc-ai `world/rules.rs` reads them: the places aside, each place's places and its remote slots passed through;
 * a remote slot with a new car in it passes through every place for a frame, one just emptied keeps its last car's rules.
 */
import { CONTACT_RULES_LEN, ROOM_REMOTES, V4RoomRules } from "./v4-room-rules";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const rules = new V4RoomRules();
const numbers = () => Array.from(rules.numbers);
const feedOf = (...ids: (string | null)[]) => ({ peerAt: (k: number) => ids[k] ?? null });
const REMOTES_AT = 21;
/** The remote slots the car at `place` passes through */
const through = (place: number) => rules.numbers[REMOTES_AT + place];

rules.begin();
check("1. nothing said: every pair touches, no place aside", rules.numbers.length === CONTACT_RULES_LEN && CONTACT_RULES_LEN === 41 && numbers().every((x) => x === 0));
rules.aside(0);
rules.aside(0);
rules.apart(0, 2);
rules.apart(0, 2);
rules.apart(1, 19);
check("2. a place aside and pairs apart are a bit each, however often they are said", rules.numbers[0] === 1 && rules.numbers[1] === 4 && rules.numbers[2] === 2 ** 19, numbers().slice(0, 4).join());
rules.begin();
check("2. and are said anew every frame", numbers().every((x) => x === 0));

const all = () => true;
rules.remotes(feedOf("anna", "ben"), [0, 1], all);
check("3. a car new in its slot passes through every place for a frame", through(0) === 3 && through(1) === 3 && through(2) === 0, `${through(0)} ${through(1)}`);
rules.begin();
rules.remotes(feedOf("anna", "ben"), [0, 1], (place, id) => !(place === 1 && id === "ben"));
check("3. then touches what it is said to", through(0) === 0 && through(1) === 2, `${through(0)} ${through(1)}`);
rules.begin();
rules.remotes(feedOf(null, "ben"), [0, 1], () => false);
check("4. a slot just emptied keeps its last car's rules and its name", through(0) === 2 && through(1) === 2 && rules.peerAt(0) === "anna");
rules.begin();
rules.remotes(feedOf("carol", "ben"), [0, 1], all);
check("4. another car in it passes through for a frame, the one beside it goes on", through(0) === 1 && through(1) === 1 && rules.peerAt(0) === "carol");
const last = ROOM_REMOTES - 1;
rules.remotes({ peerAt: (k) => (k === last ? "zoe" : null) }, [19], all);
check("5. the last slot and the last place fit", through(19) === 2 ** last && rules.numbers.every((x) => Number.isInteger(x) && x >= 0 && x < 2 ** 20));

console.log(failures === 0 ? `All ${checks} room contact rule checks passed.` : `${failures} of ${checks} checks failed.`);
if (failures > 0) process.exitCode = 1;
