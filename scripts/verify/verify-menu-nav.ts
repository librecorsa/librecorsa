/**
 * Menu navigation with a controller (owner, 24 Dec: it "latches onto a button the user doesn't want and doesn't move
 * in a predictable way").
 *   - which control a direction leads to (components/menu/nav-geometry.ts): in line before diagonal, its own group
 *     before the next, never sideways on up / down, nothing that way keeps the focus
 *   - one push of the stick or D-pad is one step (lib/input/menu-gamepad.ts): diagonals, a trembling stick, the spring
 *     back of a let-go stick, a held direction
 *
 *   npx tsx scripts/verify/verify-menu-nav.ts
 */
import { nearestToBox, pickTarget, type NavDir, type NavItem } from "../../src/components/menu/nav-geometry";
import { createDirectionTrack, menuDirection, menuNavState, type PadLike } from "../../src/lib/input/menu-gamepad";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

/** A control at x, y, w wide and h high, in the groups named (outermost first) */
const at = (ref: string, x: number, y: number, w = 100, h = 40, ...zones: string[]): NavItem<string> => ({
  ref,
  box: { left: x, top: y, right: x + w, bottom: y + h },
  zones,
});
const goes = (items: NavItem<string>[], from: string, dir: NavDir) =>
  pickTarget(items.find((i) => i.ref === from)!, items, dir)?.ref ?? "stays";
const leads = (name: string, items: NavItem<string>[], from: string, dir: NavDir, to: string) => {
  const got = goes(items, from, dir);
  check(name, got === to, got === to ? "" : `${from} ${dir} -> ${got}, wanted ${to}`);
};

console.log("Which control a direction leads to");

// A button, and a wide one below that reaches further right
const wide = [at("a", 0, 0), at("below", 0, 50, 400)];
leads("a wide neighbour below is not 'right'", wide, "a", "right", "stays");
leads("... and is what 'down' reaches", wide, "a", "down", "below");

const corner = [at("a", 0, 0), at("far", 500, 0), at("diagonal", 110, 60)];
leads("in line beats a nearer diagonal one", corner, "a", "right", "far");

// The title screen's shape: a rail on the left, a panel to its right with a tab strip on top
const screen = [
  at("r1", 0, 100, 200, 40, "rail"),
  at("r2", 0, 150, 200, 40, "rail"),
  at("r3", 0, 700, 200, 40, "rail"),
  at("tab1", 300, 100, 100, 40, "panel", "tabs"),
  at("tab2", 420, 100, 100, 40, "panel", "tabs"),
  at("row1", 300, 160, 600, 40, "panel"),
  at("row2", 300, 210, 600, 40, "panel"),
  at("foot", 800, 700, 100, 40, "panel"),
];
leads("down walks its own group past a nearer control beside it", screen, "r2", "down", "r3");
leads("down at the end of a list stays, it never steps sideways", screen, "r3", "down", "stays");
leads("up at the top of a list stays", screen, "r1", "up", "stays");
leads("right goes into the panel beside it, on the nearest control", screen, "r2", "right", "row1");
leads("left out of the panel goes back to the rail", screen, "row1", "left", "r2");
leads("up from a wide row reaches the tab strip over it (which lands on its open tab)", screen, "row1", "up", "tab2");
leads("down from the strip reaches the row under it", screen, "tab2", "down", "row1");
leads("along the strip", screen, "tab1", "right", "tab2");
leads("past the strip's end the focus stays", screen, "tab2", "right", "stays");
leads("down to a lone control off to the side, once nothing is in line", screen, "row2", "down", "foot");

// A nested group between two rows of its parent is not jumped over
const nested = [at("top", 0, 0, 300, 40, "p"), at("mid", 0, 50, 300, 40, "p", "tabs"), at("end", 0, 100, 300, 40, "p")];
leads("a group inside the group is not jumped over", nested, "end", "up", "mid");

// Left-aligned rows of different lengths, and a wrapped grid with a short last row
const rows = [at("a1", 0, 0), at("a2", 110, 0), at("a3", 220, 0), at("b1", 0, 50), at("c1", 0, 100), at("c2", 110, 100), at("c3", 220, 100)];
leads("in line in a later row beats a diagonal in the next", rows, "a3", "down", "c3");
leads("with nothing in line anywhere, down takes the next row", rows.slice(0, 4), "a3", "down", "b1");
leads("left and right never take a diagonal", rows.slice(0, 4), "b1", "right", "stays");

// A tab at the right end over content on the left only
const offset = [at("t1", 0, 0, 100, 40, "p", "tabs"), at("t2", 400, 0, 100, 40, "p", "tabs"), at("c", 0, 60, 100, 40, "p")];
leads("down from a tab with nothing under it still goes into its panel", offset, "t2", "down", "c");

// Settings rows: the options sit at the right end of their row, a narrow button above on the left
const setting = { key: "row", box: { left: 0, top: 50, right: 600, bottom: 90 } };
const settings = [at("btn", 0, 0), { ...at("opt1", 400, 50, 90), row: setting }, { ...at("opt2", 500, 50, 90), row: setting }, at("wide", 0, 100, 600)];
leads("a settings row is not passed over for its options sitting to the right", settings, "btn", "down", "opt1");
leads("... nor on the way up", settings, "wide", "up", "opt1");
const under = [settings[1], settings[2], at("near", 0, 100), at("below", 400, 140)];
leads("from an option, what is under itself comes before what is only under its row", under, "opt1", "down", "below");
leads("... which is next once nothing else is", under.slice(0, 3), "opt1", "down", "near");
leads("... and along it the options are told apart", settings, "opt1", "right", "opt2");

check(
  "the nearest control to where a gone one was",
  nearestToBox({ left: 0, top: 210, right: 100, bottom: 250 }, rows)?.ref === "c1",
);

console.log("One push, one step");

/** The directions taken by a run of stick readings 16 ms apart (each new one, as the menus act on them) */
function steps(samples: [number, number][], every = 16): string[] {
  const track = createDirectionTrack();
  const out: string[] = [];
  let was: string | null = null;
  samples.forEach(([x, y], i) => {
    const now = menuDirection(track, [], x, y, i * every);
    if (now && now !== was) out.push(now);
    was = now;
  });
  return out;
}
const is = (name: string, got: string[], want: string[]) =>
  check(name, got.join() === want.join(), got.join() === want.join() ? "" : `${got.join() || "none"}, wanted ${want.join() || "none"}`);

is("a slightly diagonal push is one step", steps([[0.3, 0.4], [0.62, 0.7], [0.68, 0.72]]), ["down"]);
is("a stick wobbling about 45 degrees does not turn", steps([[0.66, 0.72], [0.75, 0.66], [0.66, 0.74], [0.74, 0.65]]), ["down"]);
is("a stick trembling at the press point is one step", steps([[0, 0.61], [0, 0.55], [0, 0.64], [0, 0.5], [0, 0.62]]), ["down"]);
is("below the press point nothing moves", steps([[0, 0.45], [0.55, 0], [0, -0.59]]), []);
is("let go and pushed again is two", steps([[0, 0.9], [0, 0.2], [0, 0], [0, 0.9]]), ["down", "down"]);
is("a clear turn from down to right is a new step", steps([[0, 0.9], [0.7, 0.6], [0.9, 0.3]]), ["down", "right"]);
is("the spring back of a let-go stick never moves", steps([[0, 0.9], [0, -0.7], [0, 0.05], [0, 0]]), ["down"]);
is("... nor when it passes the middle first", steps([[-0.9, 0], [0, 0], [0.65, 0], [0.1, 0], [0, 0]]), ["left"]);
is("a real flick the other way counts once it holds", steps([[0, 0.9], [0, -0.9], [0, -0.9], [0, -0.9], [0, -0.9], [0, -0.9], [0, -0.9]]), ["down", "up"]);
is("the opposite way after a rest counts at once", steps([[0, 0.9], [0, 0], [0, -0.9]], 200), ["down", "up"]);

/** The D-pad's frames, as [up, down, left, right] */
function pad(frames: boolean[][]): string[] {
  const track = createDirectionTrack();
  const out: string[] = [];
  let was: string | null = null;
  frames.forEach((f, i) => {
    const now = menuDirection(track, f, 0, 0, i * 16);
    if (now && now !== was) out.push(now);
    was = now;
  });
  return out;
}
const U = [true, false, false, false];
const D = [false, true, false, false];
const DR = [false, true, false, true];
const R = [false, false, false, true];
const none = [false, false, false, false];
is("a D-pad diagonal is one direction", pad([DR]), ["down"]);
is("... and letting one of the two go first adds no step", pad([D, DR, R, R, none]), ["down"]);
is("... the other counts on its next press", pad([DR, none, R]), ["down", "right"]);
is("up then down on the D-pad are both taken", pad([U, none, D]), ["up", "down"]);

const standard = (axes: number[], pressed: number[] = []): PadLike => ({
  id: "Xbox",
  index: 0,
  mapping: "standard",
  axes,
  buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
});
const on = (s: boolean[] | null) => (s ?? []).flatMap((v, i) => (v ? [i] : []));
check("a standard pad's stick pushed into a corner asks for one direction", on(menuNavState(standard([0.8, 0.8]))).join() === "1");
check("... its buttons as before (A, Menu, LB)", on(menuNavState(standard([0, 0], [0, 9, 4]))).join() === "4,6,7");
{
  const track = createDirectionTrack();
  menuNavState(standard([0, 0.9]), track, 0);
  check("a held stick eased to 0.5 is still held", on(menuNavState(standard([0, 0.5]), track, 16)).join() === "1");
  check("... and let go below the release point", on(menuNavState(standard([0, 0.3]), track, 32)).length === 0);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll menu navigation checks passed");
