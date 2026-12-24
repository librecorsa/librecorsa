import * as THREE from "three";
import { backlit, cabinBacklight } from "../cabin-backlight";
import { DDU10_HEIGHT, DDU10_WIDTH, LED_COUNT, LED_RGB, type Ddu10, type Ddu10Buttons, type Ddu10Channels } from "./device";

/** The model's screen: a flat sheet whose UVs run 0..1 across the whole 800 x 480 picture (v down, as glTF has it) */
const SCREEN_MATERIAL = "dash_lcd_page";
/** The twenty LEDs in `Ddu10.leds` order */
const LED_NODES = [
  ...Array.from({ length: 10 }, (_, i) => `REVLED_DDU_${String(i).padStart(2, "0")}`),
  ...Array.from({ length: 5 }, (_, i) => `REVLED_DDU_L${i}`),
  ...Array.from({ length: 5 }, (_, i) => `REVLED_DDU_R${i}`),
];

const REDRAW_INTERVAL_MS = 1000 / 20;
const SCREEN_GLOW = 1.5;
/** Lit LEDs go past 1 so that they bloom */
const LED_GLOW = 3;
const LED_OFF = new THREE.Color(0.02, 0.02, 0.024);

/**
 * Shows a `Ddu10` on a car model's display: its page on the screen and its colours on the LEDs. The rig's materials may
 * be shared with other cars in the same body, so this puts its own on and `dispose` gives the model its old ones back.
 */
export class Ddu10ModelScreen {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly undo: (() => void)[] = [];
  private readonly lamps: (THREE.MeshBasicMaterial | null)[] = [];
  /** The LEDs and their brightness as they were last lit */
  private shownLeds = "";
  private lastDrawMs = -Infinity;

  /** null when the model has no DDU 10 screen */
  static attach(root: THREE.Object3D, device: Ddu10): Ddu10ModelScreen | null {
    if (typeof document === "undefined") return null;
    let screen: THREE.Mesh | null = null;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !Array.isArray(mesh.material) && mesh.material.name === SCREEN_MATERIAL) screen ??= mesh;
    });
    const canvas = document.createElement("canvas");
    canvas.width = DDU10_WIDTH;
    canvas.height = DDU10_HEIGHT;
    const ctx = canvas.getContext("2d", { alpha: false });
    return screen && ctx ? new Ddu10ModelScreen(root, screen, device, canvas, ctx) : null;
  }

  private constructor(root: THREE.Object3D, screen: THREE.Mesh, readonly device: Ddu10, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    this.ctx = ctx;
    // As the game's other live screens: uploaded as it is, decoded from sRGB in the shader, no mipmaps
    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = false;
    texture.colorSpace = THREE.NoColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.anisotropy = 4;
    this.texture = texture;
    const material = new THREE.MeshStandardMaterial({ color: 0x050506, emissive: 0xffffff, emissiveMap: texture, roughness: 0.18, metalness: 0 });
    material.defines = { ...material.defines, DECODE_VIDEO_TEXTURE_EMISSIVE: "" };
    this.wear(screen, material, backlit(material, SCREEN_GLOW));

    for (const name of LED_NODES) {
      let led: THREE.Mesh | null = null;
      root.getObjectByName(name)?.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) led ??= o as THREE.Mesh;
      });
      if (!led) {
        this.lamps.push(null);
        continue;
      }
      const lamp = new THREE.MeshBasicMaterial();
      this.wear(led, lamp);
      this.lamps.push(lamp);
    }
  }

  private wear(mesh: THREE.Mesh, material: THREE.Material, unlit?: () => void): void {
    const before = mesh.material;
    mesh.material = material;
    this.undo.push(() => {
      mesh.material = before;
      unlit?.();
      material.dispose();
    });
  }

  /** Every frame; the page itself is redrawn twenty times a second */
  update(channels: Ddu10Channels, nowMs: number, buttons?: Ddu10Buttons): void {
    const { device } = this;
    device.update(channels, nowMs, buttons);
    this.lightLeds();
    if (nowMs - this.lastDrawMs < REDRAW_INTERVAL_MS && nowMs >= this.lastDrawMs) return;
    this.lastDrawMs = nowMs;
    device.draw(this.ctx);
    if (device.screenLevel < 1) {
      this.ctx.fillStyle = `rgba(0,0,0,${1 - device.screenLevel})`;
      this.ctx.fillRect(0, 0, DDU10_WIDTH, DDU10_HEIGHT);
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    for (const undo of this.undo) undo();
    this.texture.dispose();
  }

  private lightLeds(): void {
    const { leds, ledLevel } = this.device;
    const cabin = cabinBacklight();
    const key = `${leds.join()} ${ledLevel} ${cabin}`;
    if (key === this.shownLeds) return;
    this.shownLeds = key;
    for (let i = 0; i < LED_COUNT; i++) {
      const color = this.lamps[i]?.color;
      const lit = leds[i];
      if (!color) continue;
      if (!lit) {
        color.copy(LED_OFF);
        continue;
      }
      const [r, g, b] = LED_RGB[lit];
      color.setRGB(r, g, b, THREE.SRGBColorSpace).multiplyScalar(LED_GLOW * ledLevel * cabin);
    }
  }
}
