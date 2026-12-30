import { cameraScene } from "./driving-scenes";
import { svg } from "./road";
import { type Tone, tone } from "./scene";

/** The other devices of the setup, as SVG text, in the same flat tones as the keyboard */
const W = 720;
const H = 352;
const desk = () => `<rect width="${W}" height="${H}" fill="${tone("well")}"/>`;

/** An outlined part, as the controller's (`PadArt`) */
const part = (d: string, fill: Tone, edge: Tone = "dim", width = 2) => `<path d="${d}" fill="${tone(fill)}" stroke="${tone(edge)}" stroke-width="${width}" stroke-linejoin="round"/>`;
const box = (x: number, y: number, w: number, h: number, r: number, fill: Tone, edge: Tone | null = null) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${tone(fill)}"${edge ? ` stroke="${tone(edge)}" stroke-width="2"` : ""}/>`;
const disc = (x: number, y: number, r: number, fill: Tone, edge: Tone = "dim") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${tone(fill)}" stroke="${tone(edge)}" stroke-width="2"/>`;

/** A pedal: its face on an arm, lit like every control the player drives with, three slots cut through it */
function pedal(x: number, top: number, w: number, h: number): string {
  const slots = Math.round(h / 26);
  return (
    box(x - 7, top + h - 12, 14, 262 - top - h + 12, 0, "slate", "dim") +
    box(x - w / 2, top, w, h, 9, "chalk") +
    Array.from({ length: slots }, (_, i) => box(x - w * 0.3, top + (h * (i + 0.5)) / slots - 3.5, w * 0.6, 7, 3.5, "well")).join("")
  );
}

/** A racing wheel straight on, and its two pedals beside it: brake wide, throttle long */
export function wheelScene(): string {
  // Drawn about the wheel's middle; the left half of each part, then its mirror image
  const both = (half: string) => `${half}<g transform="scale(-1 1)">${half}</g>`;
  const paddle = part("M-96 -62L-158 -92Q-172 -96 -172 -80V-34Q-172 -24 -162 -24L-100 -20Z", "titanium");
  const grip = part(
    "M-104 -96C-124 -104 -146 -98 -157 -80C-172 -54 -178 -18 -174 20C-171 54 -162 84 -146 104C-134 119 -112 122 -100 110C-91 101 -92 90 -98 79C-109 58 -116 34 -117 8C-118 -14 -115 -34 -108 -52C-101 -68 -92 -90 -104 -96Z",
    "carbon",
  );
  // Where the thumb rests: the grip's inner face, a tone up
  const thumb = `<path d="M-117 -78C-136 -66 -147 -34 -148 -2C-148 32 -141 62 -127 86" fill="none" stroke="${tone("line")}" stroke-width="7" stroke-linecap="round"/>`;
  const plate = part(
    "M0 -98H88C104 -98 114 -92 119 -80L127 -54C131 -40 131 -26 128 -12L118 36C113 58 101 74 82 84L58 96C50 100 42 102 32 102H-32C-42 102 -50 100 -58 96L-82 84C-101 74 -113 58 -118 36L-128 -12C-131 -26 -131 -40 -127 -54L-119 -80C-114 -92 -104 -98 -88 -98Z",
    "line",
  );
  const lights = Array.from({ length: 11 }, (_, i) => box(-66 + i * 12.2, -86, 9.4, 8, 2, i < 7 ? "chalk" : "slate")).join("");
  const readouts = both(box(-60, -60, 34, 9, 2, "slate") + box(-60, -45, 34, 20, 2, "titanium") + box(-60, -19, 34, 9, 2, "titanium"));
  const gear = `<path d="M7 -58L-13 -23H16M7 -40V-12" fill="none" stroke="${tone("chalk")}" stroke-width="7" stroke-linejoin="round" stroke-linecap="round"/>`;
  const buttons = both([-64, -34, -4].map((y, i) => disc(-97 + i * 1.5, y, 10.5, "well")).join(""));
  const rotary = (x: number, y: number, deg: number) => disc(x, y, 21, "titanium") + `<g transform="rotate(${deg} ${x} ${y})">${disc(x, y, 14, "well")}<path d="M${x} ${y - 4}V${y - 12}" stroke="${tone("chalk")}" stroke-width="4" stroke-linecap="round"/></g>`;
  const wheel =
    both(paddle) +
    both(grip + thumb) +
    plate +
    box(-70, -70, 140, 68, 7, "void", "dim") +
    lights + readouts + gear + buttons +
    rotary(-62, 38, -40) + rotary(0, 58, 0) + rotary(62, 38, 35);
  return svg(
    W,
    H,
    desk() +
      `<g transform="translate(262 172) scale(1.18)">${wheel}</g>` +
      part("M530 262H660L682 292Q684 300 676 300H514Q506 300 508 292Z", "titanium") +
      pedal(564, 118, 54, 92) +
      pedal(632, 78, 38, 146),
  );
}

/** The phone in the player's hands: tilted to steer, or flat with the slider; the pedals on it where the player has them */
export function phoneScene(tilt: boolean, pedals: boolean): string {
  const [x, y, w, h] = [150, 74, 420, 204];
  const lit = tone("chalk");
  const pad = (px: number, py: number, pw: number, ph: number, fill: string) => `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="9" fill="${fill}"/>`;
  const screen = `<clipPath id="s"><rect x="${x + 12}" y="${y + 12}" width="${w - 24}" height="${h - 24}" rx="16"/></clipPath><g clip-path="url(#s)"><g transform="translate(${x + 12} ${y + 2}) scale(.55)">${cameraScene("chase").replace(/^<svg[^>]*>|<\/svg>$/g, "")}</g></g>`;
  const arrow = (side: 1 | -1) => {
    // Round the phone's end, the way it turns
    const cx = W / 2;
    const at = (deg: number, r = 262): [number, number] => [cx + side * Math.cos((deg * Math.PI) / 180) * r, H / 2 + side * Math.sin((deg * Math.PI) / 180) * r];
    const [a, b, tip] = [at(-30), at(4), at(12)];
    const [l, r] = [at(1, 246), at(1, 278)];
    const p = (v: [number, number]) => v.map((n) => n.toFixed(1)).join(" ");
    return `<path d="M${p(a)}A262 262 0 0 1 ${p(b)}" fill="none" stroke="${lit}" stroke-width="9"/><path d="M${p(tip)}L${p(l)}L${p(r)}Z" fill="${lit}" stroke="${lit}" stroke-width="5" stroke-linejoin="round"/>`;
  };
  return svg(
    W,
    H,
    desk() +
      (tilt ? arrow(1) + arrow(-1) : "") +
      `<g transform="rotate(${tilt ? 13 : 0} ${W / 2} ${H / 2})">` +
      `<rect x="${x}" y="${y + 9}" width="${w}" height="${h}" rx="28" fill="${tone("titanium")}"/><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="28" fill="${tone("keyline")}"/><rect x="${x + 4}" y="${y + 4}" width="${w - 8}" height="${h - 8}" rx="24" fill="${tone("void")}"/>` +
      screen +
      (pedals ? pad(x + w - 116, y + h - 92, 34, 62, tone("slate")) + pad(x + w - 70, y + h - 108, 34, 78, lit) : "") +
      (tilt ? "" : `<rect x="${x + 34}" y="${y + h - 58}" width="118" height="12" rx="6" fill="${tone("dim")}"/><circle cx="${x + 112}" cy="${y + h - 52}" r="19" fill="${lit}"/>`) +
      `</g>`,
  );
}
