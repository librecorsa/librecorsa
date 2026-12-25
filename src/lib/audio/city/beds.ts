import type { CitySample, CitySamples } from "./samples";

/**
 * What a city sounds like where nothing in particular is heard: its day, its night, and the people on its pavements.
 * Stereo recordings played round and round and mixed by the hour, the weather and the place.
 */
type Bed = Extract<CitySample, "day" | "night" | "people">;

const BEDS: readonly Bed[] = ["day", "night", "people"];
/** How loud each is at its fullest (the files are all at one loudness) */
const LEVEL: Readonly<Record<Bed, number>> = { day: 0.28, night: 0.22, people: 0.2 };

export interface CityPlace {
  /** How far the street lamps are on (0..1): the city's evening is its lamps' */
  night: number;
  /** 0..1 */
  rain: number;
  /** How fast the listener moves (m/s) */
  speedMs: number;
  /** From the listener to the nearest street's middle, and up from the street (m) */
  streetM: number;
  heightM: number;
  /** How much of a crowd is really round the listener (0..1); left out where nobody is drawn */
  crowd?: number;
}

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1);

/** Each bed's share of its level (0..1) */
export function bedShares(at: CityPlace, out: Record<Bed, number>): void {
  const night = clamp01(at.night);
  // (equal power: the two are different recordings)
  out.day = Math.cos((night * Math.PI) / 2);
  out.night = Math.sin((night * Math.PI) / 2);
  // People are there by day and in the evening, stay in when it rains, and are heard from their own street only: a car
  // that hurries past leaves each one behind
  const pavement = clamp01(1 - (at.streetM - 12) / 40) * clamp01(1 - (at.heightM - 5) / 40);
  const hurry = clamp01((at.speedMs - 4) / 14);
  // With people on the pavements it is theirs: fewer of them by night and in rain already
  const low = clamp01(1 - (at.heightM - 5) / 40);
  const near = at.crowd === undefined ? (1 - 0.75 * night) * (1 - 0.8 * clamp01(at.rain)) * pavement : clamp01(at.crowd) * low;
  out.people = near * (1 - 0.8 * hurry);
}

export class CityBeds {
  private readonly shares: Record<Bed, number> = { day: 0, night: 0, people: 0 };
  private readonly playing = new Map<Bed, { source: AudioBufferSourceNode; gain: GainNode }>();

  constructor(
    private readonly ctx: AudioContext,
    private readonly bus: AudioNode,
    private readonly samples: CitySamples
  ) {}

  /** Once a frame; null: nobody is in the city to hear it */
  update(at: CityPlace | null): void {
    const now = this.ctx.currentTime;
    if (at) bedShares(at, this.shares);
    for (const bed of BEDS) {
      const share = at ? this.shares[bed] : 0;
      let on = this.playing.get(bed);
      if (!on) {
        // (nothing is fetched for a bed nobody would hear)
        const buffer = share > 0.02 ? this.samples.want(this.ctx, bed) : null;
        if (!buffer) continue;
        const source = new AudioBufferSourceNode(this.ctx, { buffer, loop: true });
        const gain = new GainNode(this.ctx, { gain: 0 });
        source.connect(gain).connect(this.bus);
        source.start(now, Math.random() * buffer.duration);
        this.playing.set(bed, (on = { source, gain }));
      }
      on.gain.gain.setTargetAtTime(share * LEVEL[bed], now, at ? 0.7 : 0.1);
    }
  }

  dispose(): void {
    for (const { source, gain } of this.playing.values()) {
      source.stop();
      gain.disconnect();
    }
    this.playing.clear();
  }
}
