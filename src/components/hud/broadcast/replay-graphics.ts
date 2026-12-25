/**
 * The broadcast's graphics for the replay that is open: who is in it, the look for their cars, and the moment it is at.
 * One of these draws both the layer over the picture (ReplayBroadcast.tsx) and the frames of a clip (ClipExport.tsx).
 */
import { DRIVER_S, lowerThirdAt, packageFor, TITLE_FROM_S, TITLE_S, type BroadcastCar, type BroadcastChoice, type BroadcastEvent, type BroadcastPackage, type LowerThird } from "@/lib/broadcast/programme";
import type { ReplayBroadcastSource, ReplaySourceCar } from "@/lib/broadcast/replay-source";
import { carById, carClass } from "@/lib/cars/car-registry";
import type { ClipOverlay } from "@/lib/replay-clip/clip-export";
import { currentUnits } from "@/lib/settings/ui-prefs";
import { SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { showDriver, type ShowContext } from "@/lib/show/show-context";
import { gearLabel } from "../styles/hud-style-parts";
import type { Ink } from "./kit";
import { BroadcastPainter, pageFonts, unitPx } from "./painter";
import type { BroadcastGauge, BroadcastWords } from "./scene";

/** For how long the picture has followed the car it is on: a new one is introduced (programme.ts) */
export class FocusClock {
  private id = "";
  private sinceS = 0;

  /** `clockS` runs as the viewer's time does; while the opening title is up the car's time on screen hasn't begun */
  heldFor({ source, event, opening }: GraphicsNow, clockS: number): number {
    const { focusId, timeS } = source;
    if (opening || clockS < this.sinceS) this.sinceS = clockS;
    else if (focusId !== this.id) {
      // From one car of a fight to the other: the viewer knows them both by now
      const met =
        clockS - this.sinceS >= DRIVER_S &&
        event.timing.battles().some((b) => b.fromS <= timeS && b.toS >= timeS && ((b.ahead === focusId && b.behind === this.id) || (b.behind === focusId && b.ahead === this.id)));
      if (!met) this.sinceS = clockS;
    }
    this.id = focusId;
    return clockS - this.sinceS;
  }
}

export interface GraphicsFrame {
  /** Device pixels to a CSS pixel of the picture drawn on */
  px: number;
  /** Pixels at the bottom taken by the replay's controls */
  bottomPx: number;
  focusForS: number;
  still: boolean;
  /** The lower third, settled while the replay is paused, and how far ahead the rest of the graphics are (s) */
  card: LowerThird | null;
  introS: number;
}

/** What the graphics are drawn from just now */
export interface GraphicsNow {
  source: ReplayBroadcastSource;
  event: BroadcastEvent;
  look: BroadcastPackage;
  /** The opening title is up, or about to be */
  opening: boolean;
}

export class ReplayGraphics {
  choice: BroadcastChoice = "auto";
  /** The names and numbers of a career's field; null outside one */
  context: ShowContext | null = null;
  venue = "";
  words: BroadcastWords | null = null;

  private made: { source: ReplayBroadcastSource; context: ShowContext | null; venue: string; event: BroadcastEvent; look: BroadcastPackage } | null = null;
  private readonly painters = new WeakMap<Ink, BroadcastPainter>();

  constructor(private readonly read: () => ReplayBroadcastSource | null) {}

  now(): GraphicsNow | null {
    if (this.choice === "off") return null;
    const source = this.read();
    if (!source) {
      this.made = null;
      return null;
    }
    let { made } = this;
    if (made?.source !== source || made.context !== this.context || made.venue !== this.venue) {
      const event = eventOf(source, this.context, this.venue);
      this.made = made = { source, context: this.context, venue: this.venue, event, look: packageFor(event.cars.values()) };
    }
    const { event } = made;
    return {
      source,
      event,
      look: this.choice === "auto" ? made.look : this.choice,
      opening: event.fromTheStart && source.timeS < event.startS + TITLE_FROM_S + TITLE_S,
    };
  }

  /** The lower third at the moment the replay is at */
  cardOf({ source, event }: GraphicsNow, focusForS: number): LowerThird | null {
    return lowerThirdAt(event, source.timeS, source.focusId, focusForS);
  }

  /** Draws them over a picture `w` × `h` pixels big */
  paint(g: Ink, w: number, h: number, now: GraphicsNow, frame: GraphicsFrame): void {
    if (!this.words) return;
    let painter = this.painters.get(g);
    if (!painter) this.painters.set(g, (painter = new BroadcastPainter(g, pageFonts(), this.words)));
    painter.setWords(this.words);
    const { source, event, look } = now;
    const moment = {
      tS: source.timeS,
      focusId: source.focusId,
      focusForS: frame.focusForS,
      gauge: gaugeOf(source),
      places: source.frame?.cars ?? [],
      bottom: frame.bottomPx / unitPx(w, h, frame.px),
      card: frame.card,
      introS: frame.introS,
    };
    painter.draw(w, h, look, event, moment, frame.px, frame.still);
  }

  /** The graphics on a clip's frames: the car it follows is introduced as the clip begins */
  readonly clipOverlay = (): ClipOverlay | null => {
    if (!this.now()) return null;
    const clock = new FocusClock();
    return (g, w, h) => {
      const now = this.now();
      if (!now) return;
      const focusForS = clock.heldFor(now, now.source.timeS);
      // A 720p clip is watched as large as a 1080p one: its graphics are as big a part of the picture
      this.paint(g, w, h, now, { px: Math.min(1, h / 1080), bottomPx: 0, focusForS, still: false, card: this.cardOf(now, focusForS), introS: 0 });
    };
  };
}

function eventOf(source: ReplayBroadcastSource, context: ShowContext | null, venue: string): BroadcastEvent {
  const { buffer, timing, lengthM, totalLaps, outline, oneWay } = source;
  const cars = new Map(source.cars.map((car) => [car.id, driverOf(car, context)]));
  return {
    timing,
    cars,
    venue,
    lengthM,
    totalLaps,
    outline,
    oneWay,
    startS: buffer.startS,
    fromTheStart: !buffer.windowFull,
  };
}

/** A driver as the graphics name them: a career's own names, else what the race knows them by */
function driverOf(car: ReplaySourceCar, context: ShowContext | null): BroadcastCar {
  const def = carById(car.carId);
  const cls = carClass(def.classId);
  const known = showDriver(context, car.code, car.color, car.isPlayer);
  let { first, last } = known;
  if (!first && last === car.code && car.name) {
    const words = car.name.trim().split(/\s+/);
    last = words.pop() || car.code;
    first = words.join(" ");
  }
  // A stand-in's number ("Driver 7") is no surname
  if (first && /^\d+$/.test(last)) {
    last = `${first} ${last}`;
    first = "";
  }
  return {
    id: car.id,
    code: car.code,
    first,
    last,
    number: known.number,
    color: car.color,
    isPlayer: car.isPlayer,
    classId: def.classId,
    className: cls.title,
    classColor: cls.color,
    car: def.title,
  };
}

function gaugeOf(source: ReplayBroadcastSource): BroadcastGauge | null {
  const car = source.frame?.cars.find((c) => c.id === source.focusId);
  if (!car) return null;
  const { speed } = currentUnits();
  const limiterRpm = source.cars.find((c) => c.id === source.focusId)?.limiterRpm ?? 0;
  const known = !car.gearEstimated;
  const kmh = Number.isFinite(car.speedKmh) ? Math.max(0, car.speedKmh) : 0;
  return {
    speed: speedIn(kmh, speed),
    unit: SPEED_LABEL[speed],
    gear: known && Number.isFinite(car.gear) ? gearLabel(Math.round(car.gear)) : null,
    revs: known && limiterRpm > 0 && Number.isFinite(car.rpm) ? Math.max(0, Math.min(1, car.rpm / limiterRpm)) : null,
    throttle: car.throttle,
    brake: car.brake,
  };
}
