import { cameraScene } from "./driving-scenes";
import { svg } from "./road";
import { block, type Camera, draw, type Face, type Ink, patchesSvg, tone, type V3 } from "./scene";
import { steeringWheel } from "./steering-wheel";

/** The other devices of the setup, as SVG text, in the same flat tones as the keyboard */
const W = 720;
const H = 352;
const desk = () => `<rect width="${W}" height="${H}" fill="${tone("well")}"/>`;

const METAL: Ink = { dark: "titanium", light: "slate" };
const BASE: Ink = { dark: "carbon", light: "line" };
const PAD: Ink = { dark: "line", light: "fog" };
const HOLE: Ink = { dark: "void", light: "void", flat: true };

/** A pedal: its face leaning back on an arm, with a row of slots */
function pedal(x: number, w: number, y0: number, y1: number): Face[] {
  const lean = (y: number) => y * 0.3;
  const face = (a: number, b: number, c: number, d: number, off: number, ink: Ink): Face => ({ p: [[a, c, lean(c) - off], [b, c, lean(c) - off], [b, d, lean(d) - off], [a, d, lean(d) - off]], ink, two: true, bias: off * 4 });
  const slots = Math.round((y1 - y0) / 0.034);
  return [
    ...block([[x - 0.012, 0, 0.03], [x + 0.012, 0, 0.03], [x + 0.012, 0, 0.06], [x - 0.012, 0, 0.06], [x - 0.012, y1 - 0.02, lean(y1) + 0.01], [x + 0.012, y1 - 0.02, lean(y1) + 0.01], [x + 0.012, y1 - 0.02, lean(y1) + 0.04], [x - 0.012, y1 - 0.02, lean(y1) + 0.04]], METAL),
    ...block([[x - w, y0, lean(y0) - 0.012], [x + w, y0, lean(y0) - 0.012], [x + w, y0, lean(y0)], [x - w, y0, lean(y0)], [x - w, y1, lean(y1) - 0.012], [x + w, y1, lean(y1) - 0.012], [x + w, y1, lean(y1)], [x - w, y1, lean(y1)]], PAD),
    ...Array.from({ length: slots }, (_, i) => face(x - w * 0.62, x + w * 0.62, y0 + 0.017 + i * 0.034, y0 + 0.027 + i * 0.034, 0.013, HOLE)),
  ];
}

/** A formula wheel turned into a corner, and its two pedals */
export function wheelScene(): string {
  const a = 0.2;
  const cam: Camera = { at: [0.035, 0.05, -0.75], look: [0.066, -0.008, 0], fov: 19.5, w: W, h: H };
  const wheel = steeringWheel((x, y, d = 0): V3 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a), -d]).map((f, i) => ({ ...f, bias: i * 0.01 }));
  const feet: Camera = { at: [-0.25, 0.42, -1.3], look: [-0.2, 0.1, 0], fov: 17, w: W, h: H };
  const pedals = [...block([[-0.13, -0.02, -0.08], [0.13, -0.02, -0.08], [0.13, -0.02, 0.16], [-0.13, -0.02, 0.16], [-0.13, 0, -0.08], [0.13, 0, -0.08], [0.13, 0, 0.16], [-0.13, 0, 0.16]], BASE), ...pedal(-0.06, 0.038, 0.09, 0.2), ...pedal(0.065, 0.024, 0.05, 0.22)];
  return svg(W, H, desk() + patchesSvg(draw(pedals, feet)) + patchesSvg(draw(wheel, cam)));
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
