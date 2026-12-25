import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { SteeringWheelDisplay, type WheelScreenSpec } from "./steering-display";
import { AcDigitalItems, type AcDigitalItem } from "./ac-digital-items";
import {
  createLcGt3WheelScreen,
  createLmdhWheelScreen,
  LMDH_WHEEL_HIDE_MATERIALS,
  LMDH_WHEEL_SCREEN_MATERIAL,
  type LiveWheelScreen,
} from "./gt3-dash-display";
import { LazyDashScreen } from "./simhub-dash/lazy-screen";
import { backlit, cabinBacklight, nightlit } from "./cabin-backlight";

/** One shift light: its node under `STEER`, the rpm it comes on at and its colour (0..1 RGB) */
interface RevLed {
  node: string;
  /** For a row of lights in one mesh: the light's place in the table, and its field on the row's picture (`LitFields`) */
  field?: number;
  rpm: number;
  color: [number, number, number];
}

/** The CAR node's `revLeds` extras (scripts/cars/port_ac_car.py, from the mod's digital_instruments.ini) */
interface RevLedTable {
  leds: RevLed[];
  /** Past this rpm every lit LED blinks at `blinkHz` */
  blinkRpm?: number;
  blinkHz?: number;
}

/**
 * The node `root` holds under a GLB node name: three's loader strips reserved characters from `name` ("ren_wheel.008"
 * -> "ren_wheel008") and keeps the GLB's own in `userData.name`, so a name from the extras is matched there first
 */
function nodeByGlbName(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
  let found: THREE.Object3D | undefined;
  root.traverse((o) => {
    if (!found && o.userData?.name === name) found = o;
  });
  return found ?? root.getObjectByName(name);
}

/**
 * Shift lights drawn as whole rows: every light's points lie on a field of its own, one of as many side by side as the
 * car's table has lights. The rows share one glow picture with a texel per field, in the light's colour while it is lit and
 * black while it isn't, so any number of lights switch one by one in one draw per row
 */
class LitFields {
  readonly mat: THREE.MeshStandardMaterial;
  private readonly glow: THREE.DataTexture;
  private readonly texels: Uint8Array;
  private readonly originals = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  /** The lights lit now, a bit for each field (a car has twenty or so, well under 32) */
  private lit = 0;

  constructor(
    base: THREE.MeshStandardMaterial,
    private readonly leds: readonly RevLed[]
  ) {
    this.texels = new Uint8Array(leds.length * 4);
    this.glow = new THREE.DataTexture(this.texels, leds.length, 1);
    this.glow.colorSpace = THREE.SRGBColorSpace;
    this.glow.needsUpdate = true;
    this.mat = base.clone();
    this.mat.emissive.setRGB(1, 1, 1);
    this.mat.emissiveMap = this.glow;
    this.mat.emissiveIntensity = 0;
  }

  /** A row's meshes, lit by these fields from now on */
  add(meshes: readonly THREE.Mesh[]): void {
    for (const m of meshes) {
      if (m.material === this.mat) continue;
      this.originals.set(m, m.material);
      m.material = this.mat;
    }
  }

  /** Lights what comes on up to `rpm` (below zero: nothing) */
  update(rpm: number, intensity: number): void {
    this.mat.emissiveIntensity = intensity;
    let lit = 0;
    this.leds.forEach((led, k) => {
      if (rpm >= led.rpm) lit |= 1 << k;
    });
    if (lit === this.lit) return;
    this.lit = lit;
    const colour = new THREE.Color();
    this.leds.forEach((led, k) => {
      const on = (lit >> k) & 1;
      const hex = on ? colour.setRGB(...led.color).getHex(THREE.SRGBColorSpace) : 0;
      this.texels.set([hex >> 16, (hex >> 8) & 255, hex & 255, 255], k * 4);
    });
    this.glow.needsUpdate = true;
  }

  dispose(): void {
    for (const [m, material] of this.originals) m.material = material;
    this.mat.dispose();
    this.glow.dispose();
  }
}

/** How bright a lit LED glows over its bulb texture in daylight (dimmed at night with the cabin's screens) */
const LED_INTENSITY = 2.4;

/**
 * Wheels whose screen is not an `INT_DISPLAY` mesh, or shows a page of the car's own, by car: where the screen is, the
 * page, and the materials of the still pictures printed over it that the live page replaces (hidden)
 */
interface PortedWheelScreenConfig extends WheelScreenSpec {
  hide?: readonly string[];
  kind?: "lmdh" | "lc-gt3";
}

const WHEEL_SCREENS: Readonly<Record<string, PortedWheelScreenConfig>> = {
  // The LC-LMDH body's wheel: a 102 x 66 mm screen (1.54 : 1) running the Bosch/Cosworth prototype dash page,
  // with a still green / amber / red bar down the right edge that the live page replaces
  "lc-lmdh": {
    material: LMDH_WHEEL_SCREEN_MATERIAL,
    kind: "lmdh",
    hide: LMDH_WHEEL_HIDE_MATERIALS,
  },
  // The LC-GT3's 1.72 : 1 screen, with a page of its own
  "lc-gt3": { material: "INT_DISPLAY", kind: "lc-gt3" },
};

/**
 * Cars whose dash screen (on the body, not the wheel) shows a baked SimHub dash (simhub-dash/), by car: the dash and
 * the screen mesh's material. Without the hosted dash the model's own picture of the screen stays
 */
export const BODY_DASHES: Readonly<Record<string, { url: string; material: string }>> = {
  // The BMW M6 GT3's dash LCD (the mod's INT_LCD), Ignacio Prieto's dash for the car
  "bmw-m6-gt3": { url: "/cars/bmw-m6-gt3/dash/dash.json", material: "lcd_017" },
};

/**
 * LCDs with black digits lit from behind, by car: the screen's material, and the colour and strength its own picture
 * glows with, all day or (`nightOnly`) as the daylight goes. The model carries only the picture
 */
const LIT_SCREENS: Readonly<Record<string, { material: string; color: readonly [number, number, number]; glow: number; nightOnly?: boolean }>> = {
  // The Euro NASCAR's blue dash logger, lit whenever the car runs [spec digital_instruments.ini FUEL_WARNING_1
  // EMISSIVE 0,8,19]; the picture's grey is 0.009 linear, so this glow puts it at 0.8 of its blue
  euronascar: { material: "lcd_013", color: [0, 8 / 19, 1], glow: 90 },
  // The MX-5 Cup's grey LCD: daylight reads it, and at night it was as black as its digits. The mod gives it no light;
  // this one is ours, about half as bright as the Euro NASCAR's at night
  "mx5-cup": { material: "lcd_007", color: [1, 1, 1], glow: 0.12, nightOnly: true },
};

/**
 * The live steering wheel of a ported car: its screen (the `INT_DISPLAY` mesh under `STEER`, drawn by
 * `SteeringWheelDisplay` with the car's own LED range, or a dedicated prototype page for `lc-lmdh`) and its shift
 * lights (the `STEER` children the CAR node's `revLeds` extras list, which the rig puts on `STEER`: each lit in its
 * colour from its rpm, all blinking past `blinkRpm`), and the texts an Assetto Corsa car's digital_instruments.ini
 * writes in its LCD windows (the `digitalItems` extras, `AcDigitalItems`), and a baked dash on the car's dash screen where
 * `BODY_DASHES` has one. The rig shares the GLB template's materials
 * between cars, so each LED gets its own material copy; `dispose` puts the template's back.
 */
export class PortedWheelDash {
  readonly found: boolean;
  private readonly screen: LiveWheelScreen | null = null;
  private readonly hiddenOverlays: { mesh: THREE.Object3D; visible: boolean }[] = [];
  private readonly leds: { led: RevLed; meshes: THREE.Mesh[]; originals: THREE.Material[]; mat: THREE.MeshStandardMaterial }[] = [];
  /** The shift lights drawn as whole rows, on a car whose table gives each a field */
  private rows: LitFields | null = null;
  private readonly blinkRpm: number = Infinity;
  private readonly blinkHz: number = 5;
  /** The texts the mod's digital_instruments.ini writes in the wheel's LCD windows (the CAR node's `digitalItems`) */
  private readonly items: AcDigitalItems | null = null;
  /** The screen lit from behind (`LIT_SCREENS`): its meshes, the template's material and this car's lit copy */
  private readonly litScreen: { meshes: THREE.Mesh[]; original: THREE.Material; mat: THREE.MeshStandardMaterial; unlit: () => void } | null = null;
  /** The baked dash on the body's dash screen (`BODY_DASHES`) */
  private readonly bodyDash: LazyDashScreen | null = null;

  /**
   * The dash of the ported body under `root`, once its GLB has loaded (null until then); `found` is false for a car
   * whose wheel has neither a screen nor shift lights
   */
  static from(root: THREE.Object3D, revRange: readonly [number, number], carId?: string, maxRpm?: number): PortedWheelDash | null {
    // The rig moves the model's STEER node onto the body, with the CAR node's revLeds extras on it
    const steer = root.getObjectByName("STEER");
    if (!steer) return null;
    const table = (steer.userData?.revLeds as RevLedTable | undefined) ?? null;
    const bodyDash = carId === undefined ? undefined : BODY_DASHES[carId];
    return new PortedWheelDash(
      steer,
      table,
      revRange,
      carId === undefined ? undefined : WHEEL_SCREENS[carId],
      bodyDash && new LazyDashScreen(root, { ...bodyDash, revRange, maxRpm: maxRpm ?? revRange[1] }),
      carId === undefined ? undefined : LIT_SCREENS[carId]
    );
  }

  private constructor(
    steer: THREE.Object3D,
    table: RevLedTable | null,
    revRange: readonly [number, number],
    spec?: PortedWheelScreenConfig,
    bodyDash?: LazyDashScreen,
    litScreen?: (typeof LIT_SCREENS)[string]
  ) {
    this.bodyDash = bodyDash ?? null;
    if (litScreen) {
      const meshes: THREE.Mesh[] = [];
      steer.parent?.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !Array.isArray(m.material) && m.material.name === litScreen.material) meshes.push(m);
      });
      const original = meshes[0]?.material as THREE.MeshStandardMaterial | undefined;
      if (original?.isMeshStandardMaterial && original.map) {
        const mat = original.clone();
        mat.emissive.setRGB(...litScreen.color);
        mat.emissiveMap = original.map;
        for (const m of meshes) m.material = mat;
        this.litScreen = { meshes, original, mat, unlit: (litScreen.nightOnly ? nightlit : backlit)(mat, litScreen.glow) };
      }
    }
    if (spec?.kind === "lmdh") {
      this.screen = createLmdhWheelScreen(steer, revRange);
    } else if (spec?.kind === "lc-gt3") {
      this.screen = createLcGt3WheelScreen(steer, revRange);
    } else {
      const screen = new SteeringWheelDisplay(steer, revRange, spec);
      this.screen = screen.found ? screen : null;
    }
    if (spec?.hide?.length) {
      const hide = new Set(spec.hide);
      steer.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || Array.isArray(m.material) || !hide.has(m.material.name)) return;
        this.hiddenOverlays.push({ mesh: m, visible: m.visible });
        m.visible = false;
      });
    }
    if (this.screen) {
      // Hide leftover AC LCD overlay quads (e.g. MTRacing 496R's STEER_wheel_lcd) that sit in front of INT_DISPLAY
      steer.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || Array.isArray(m.material)) return;
        if (m.material.name === "wheel_lcd") {
          this.hiddenOverlays.push({ mesh: m, visible: m.visible });
          m.visible = false;
        }
      });
    }
    if (table) {
      this.blinkRpm = table.blinkRpm ?? Infinity;
      this.blinkHz = table.blinkHz ?? 5;
      for (const led of table.leds) {
        // On the wheel, or on the body beside it (a dash's lights)
        const node = nodeByGlbName(steer, led.node) ?? (steer.parent ? nodeByGlbName(steer.parent, led.node) : undefined);
        if (!node) continue;
        const meshes: THREE.Mesh[] = [];
        node.traverse((o) => {
          const m = o as THREE.Mesh;
          if (m.isMesh && !Array.isArray(m.material)) meshes.push(m);
        });
        const base = meshes[0]?.material as THREE.MeshStandardMaterial | undefined;
        if (!base?.isMeshStandardMaterial) continue;
        if (led.field !== undefined) {
          this.rows ??= new LitFields(base, table.leds);
          this.rows.add(meshes);
          continue;
        }
        const mat = base.clone();
        mat.emissive.setRGB(led.color[0], led.color[1], led.color[2]);
        mat.emissiveIntensity = 0;
        mat.emissiveMap = null;
        const originals = meshes.map((m) => m.material as THREE.Material);
        for (const m of meshes) m.material = mat;
        this.leds.push({ led, meshes, originals, mat });
      }
    }
    const items = steer.userData?.digitalItems as AcDigitalItem[] | undefined;
    if (items?.length) {
      const live = new AcDigitalItems(steer, items);
      this.items = live.found ? live : null;
    }
    this.found = this.screen !== null || this.leds.length > 0 || this.rows !== null || this.items !== null || this.bodyDash !== null || this.litScreen !== null;
  }

  update(t: CarTelemetry, nowMs: number, extra?: { deltaMs?: number | null; presetNotice?: { name: string; seq: number } | null }): void {
    this.screen?.update(t, nowMs, extra);
    this.items?.update(t, nowMs, extra);
    this.bodyDash?.update(t, nowMs, extra);
    const rpm = Number.isFinite(t.rpm) ? t.rpm : 0;
    const blinkOff = rpm >= this.blinkRpm && Math.floor((nowMs / 1000) * this.blinkHz * 2) % 2 === 1;
    const glow = LED_INTENSITY * cabinBacklight();
    for (const { led, mat } of this.leds) mat.emissiveIntensity = rpm >= led.rpm && !blinkOff ? glow : 0;
    this.rows?.update(blinkOff ? -1 : rpm, glow);
  }

  dispose(): void {
    this.screen?.dispose();
    this.items?.dispose();
    this.bodyDash?.dispose();
    if (this.litScreen) {
      const { meshes, original, mat, unlit } = this.litScreen;
      unlit();
      for (const m of meshes) m.material = original;
      mat.dispose();
    }
    for (const h of this.hiddenOverlays) h.mesh.visible = h.visible;
    this.hiddenOverlays.length = 0;
    for (const { meshes, originals, mat } of this.leds) {
      meshes.forEach((m, i) => (m.material = originals[i]));
      mat.dispose();
    }
    this.leds.length = 0;
    this.rows?.dispose();
    this.rows = null;
  }
}
