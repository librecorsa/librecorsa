import { keyLabel, type KeyBindings } from "@/lib/input/bindings";
import { path, svg } from "./road";
import { type Camera, draw, type Face, type Ink, lens, loft, outward, patchesSvg, pathOf, type Ring, tone, type V3 } from "./scene";

/** The drawn keyboard, as SVG text: real keycaps in rows, the ones that drive lit. One unit is one key's pitch */
interface Key {
  code: string;
  x: number;
  z: number;
  w: number;
}

const ROWS: readonly (readonly [number, string])[] = [
  [5.3, "Escape _1 F1 F2 F3 F4 _.5 F5 F6 F7 F8 _.5 F9 F10 F11 F12 _.3 PrintScreen ScrollLock Pause"],
  [4, "Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace:2 _.3 Insert Home PageUp"],
  [3, "Tab:1.5 KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash:1.5 _.3 Delete End PageDown"],
  [2, "CapsLock:1.75 KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter:2.25"],
  [1, "ShiftLeft:2.25 KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight:2.75 _1.3 ArrowUp"],
  [0, "ControlLeft:1.25 MetaLeft:1.25 AltLeft:1.25 Space:6.25 AltRight:1.25 MetaRight:1.25 ContextMenu:1.25 ControlRight:1.25 _.3 ArrowLeft ArrowDown ArrowRight"],
];
const KEYS: readonly Key[] = ROWS.flatMap(([z, row]) => {
  let x = 0;
  return row.split(" ").flatMap((k) => {
    if (k.startsWith("_")) {
      x += Number(k.slice(1));
      return [];
    }
    const [code, w = "1"] = k.split(":");
    const key = { code, x, z, w: Number(w) };
    x += key.w;
    return [key];
  });
});

const CAP: Ink = { dark: "carbon", light: "line" };
const LIT: Ink = { dark: "dim", light: "chalk" };
const CASE: Ink = { dark: "void", light: "titanium" };

/** The board rises a little to the back */
const SLOPE = 0.075;
const rounded = (x0: number, x1: number, z0: number, z1: number, r: number, y: (z: number) => number): Ring => {
  const out: V3[] = [];
  for (const [cx, cz, a0] of [[x1 - r, z1 - r, 0], [x0 + r, z1 - r, 90], [x0 + r, z0 + r, 180], [x1 - r, z0 + r, 270]] as const)
    for (let i = 0; i <= 3; i++) {
      const a = ((a0 + i * 30) * Math.PI) / 180;
      const z = cz + Math.sin(a) * r;
      out.push([cx + Math.cos(a) * r, y(z), z]);
    }
  return out;
};

function keycap({ x, z, w }: Key, ink: Ink): Face[] {
  const g = 0.045;
  const ring = (inset: number, h: number, r: number, back = 0) => rounded(x + g + inset, x + w - g - inset, z + g + inset + back, z + 1 - g - inset + back, r, (v) => v * SLOPE + h);
  const rings = [ring(0, 0.06, 0.1), ring(0.07, 0.38, 0.13, 0.02), ring(0.12, 0.44, 0.13, 0.025)];
  const mid: V3 = [x + w / 2, 0, z + 0.5];
  return [...loft(rings, ink), outward(rings[2], mid, ink, { bias: 0.02 })];
}

const TURN: Record<string, readonly (readonly [number, number])[]> = {
  ArrowUp: [[-0.17, -0.08], [0, 0.11], [0.17, -0.08]],
  ArrowDown: [[-0.17, 0.08], [0, -0.11], [0.17, 0.08]],
  ArrowLeft: [[0.08, 0.17], [-0.11, 0], [0.08, -0.17]],
  ArrowRight: [[-0.08, 0.17], [0.11, 0], [-0.08, -0.17]],
};

/** What a key prints, lying on its cap: the arrows drawn, the rest as text leaned with the board */
function legend(key: Key, cam: Camera, ink: string, size: number): string {
  const l = lens(cam);
  const at = (dx: number, dz: number): [number, number] => l.flat(l.view([key.x + key.w / 2 + dx, (key.z + 0.53 + dz) * SLOPE + 0.445, key.z + 0.53 + dz]));
  const arrow = TURN[key.code];
  const o = at(0, 0);
  const ex = at(0.1, 0);
  const ez = at(0, 0.1);
  if (arrow) {
    const width = Math.hypot(ex[0] - o[0], ex[1] - o[1]) * 0.75;
    return `<path d="${pathOf(arrow.map(([x, z]) => at(x * size * 1.7, z * size * 1.7)), false)}" fill="none" stroke="${ink}" stroke-width="${width.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const text = keyLabel(key.code);
  if (text.length > 1) return "";
  const m = [(ex[0] - o[0]) / 10, (ex[1] - o[1]) / 10, -(ez[0] - o[0]) / 10, -(ez[1] - o[1]) / 10].map((v) => v.toFixed(3));
  const safe = text.replace(/[&<>]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  return `<text transform="matrix(${m.join(" ")} ${o[0].toFixed(1)} ${o[1].toFixed(1)}) scale(${size})" y="17" text-anchor="middle" font-size="48" font-weight="700" font-family="system-ui,sans-serif" fill="${ink}">${safe}</text>`;
}

const desk = (w: number, h: number) => `<rect width="${w}" height="${h}" fill="${tone("well")}"/>`;

const EDGE = 0.3;
function board(x0: number, x1: number, z0: number, z1: number, cam: Camera): string {
  const ring = (out: number, h: number) => rounded(x0 - EDGE - out, x1 + EDGE + out, z0 - EDGE - out, z1 + EDGE + out, 0.35, (z) => z * SLOPE + h);
  const l = lens(cam);
  const well = rounded(x0 - 0.04, x1 + 0.04, z0 - 0.04, z1 + 0.04, 0.12, (z) => z * SLOPE + 0.1);
  const mid: V3 = [(x0 + x1) / 2, -1, (z0 + z1) / 2];
  return (
    patchesSvg(draw([...loft([ring(-0.05, -0.42), ring(0, -0.3), ring(0, 0.06), ring(-0.06, 0.12)], CASE), outward(ring(-0.06, 0.12), mid, CASE)], cam)) +
    path(pathOf(l.polygon(well)), tone("void"))
  );
}

/** The keys of one drawing, caps far to near, and what they print */
function keys(list: readonly Key[], drive: ReadonlySet<string>, cam: Camera): string {
  const lit = list.filter((k) => drive.has(k.code));
  const caps = (some: readonly Key[], ink: Ink) => some.flatMap((k) => keycap(k, ink));
  return (
    patchesSvg(draw([...caps(list.filter((k) => !drive.has(k.code)), CAP), ...caps(lit, LIT)], cam)) +
    list
      .map((k) => legend(k, cam, tone(drive.has(k.code) ? "void" : "dim"), drive.has(k.code) ? 1.12 : 0.8))
      .join("")
  );
}

/** The keyboard with the player's own driving keys lit, seen from the hand that drives */
export function keyboardScene(bindings: KeyBindings): string {
  const [w, h] = [720, 352];
  const drive = new Set([...bindings.throttle, ...bindings.brake, ...bindings.steerLeft, ...bindings.steerRight]);
  const lit = KEYS.filter((k) => drive.has(k.code));
  // Bound to the mouse or keys this board hasn't got: the letters' end
  const seen = lit.length ? lit : KEYS.filter((k) => k.code === "KeyS");
  const cx = seen.reduce((sum, k) => sum + k.x + k.w / 2, 0) / seen.length;
  const cz = seen.reduce((sum, k) => sum + k.z + 0.5, 0) / seen.length;
  const cam: Camera = { at: [cx - 1.9, 6.1, cz - 6.6], look: [cx + 0.35, 0, cz + 0.05], fov: 34, roll: -4, w, h };
  return svg(w, h, `${desk(w, h)}${board(0, 18.3, 0, 6.3, cam)}${keys(KEYS, drive, cam)}`);
}

/** The two clusters of a key layout side by side (`wide`), or the driving one alone: W A S D on the left, arrows right */
export function keyLayoutScene(drive: readonly string[], other: readonly string[], wide: boolean): string {
  const [w, h] = wide ? [1060, 224] : [288, 224];
  const arrows = drive[0]?.startsWith("Arrow");
  const cluster = ([up, left, down, right]: readonly string[], x: number): Key[] => [
    { code: up, x: x + 1, z: 1, w: 1 }, { code: left, x, z: 0, w: 1 }, { code: down, x: x + 1, z: 0, w: 1 }, { code: right, x: x + 2, z: 0, w: 1 },
  ];
  const [letters, moves] = [cluster(arrows ? other : drive, wide ? -4.7 : -1.5), cluster(arrows ? drive : other, wide ? 1.7 : -1.5)];
  const shown = wide ? [letters, moves] : [arrows ? moves : letters];
  const cam: Camera = { at: [0, 5.6, -4.6], look: [0, 0.1, 0.94], fov: 22, w, h };
  const lit = new Set(drive);
  return svg(w, h, desk(w, h) + shown.map((c) => board(c[1].x, c[1].x + 3, 0, 2, cam) + keys(c, lit, cam)).join(""));
}
