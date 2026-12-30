/**
 * A private room's race in its host's V4 world: which cars pass through which this frame, and which stand aside, as V4
 * takes them (`set_contact_rules`, crates/lc-ai `world/rules.rs`). V4 has the host's car (grid place 0), the room's AI
 * cars and the other players' cars as bodies (v4-remote-cars.ts); the page judges each pair by the room's rules
 * (mp-contact.ts) and V4 resolves the contact of those that touch.
 *
 * No DOM, no three.js; nothing allocated a frame.
 */
import type { V4RemoteFeed } from "./v4-remote-cars";

/** Grid places in V4's world, and the other players' cars it takes */
const PLACES = 20;
export const ROOM_REMOTES = 19;
/** The places aside, then for each place its places and its remote cars passed through: a bit mask each */
export const CONTACT_RULES_LEN = 1 + 2 * PLACES;

export class V4RoomRules {
  readonly numbers = new Float64Array(CONTACT_RULES_LEN);
  /** The car in each remote slot at the last frame's rules */
  private readonly slotWas: (string | null)[] = new Array<string | null>(ROOM_REMOTES).fill(null);

  /** A new frame's rules: every pair of the world's own cars touches, and none stands aside */
  begin(): void {
    this.numbers.fill(0, 0, 1 + PLACES);
  }

  /** The car at `place` is out of play: not stepped, touched or seen, and goes on as it was once back */
  aside(place: number): void {
    this.numbers[0] += this.has(0, place) ? 0 : 2 ** place;
  }

  /** The cars at places `a` and `b` pass through each other */
  apart(a: number, b: number): void {
    if (!this.has(1 + a, b)) this.numbers[1 + a] += 2 ** b;
  }

  /**
   * The remote cars of the frame's feed: whether each touches the car at each of `places`. V4 may take the rules a step
   * before the feed that goes with them, so a slot just emptied keeps its last car's, and one with a new car in it
   * passes through every place for a frame
   */
  remotes(feed: Pick<V4RemoteFeed, "peerAt">, places: readonly number[], solid: (place: number, peerId: string) => boolean): void {
    for (let k = 0; k < ROOM_REMOTES; k++) {
      const id = feed.peerAt(k);
      if (id === null) continue;
      const fresh = this.slotWas[k] !== id;
      this.slotWas[k] = id;
      for (const place of places) {
        const at = 1 + PLACES + place;
        const apart = fresh || !solid(place, id);
        if (apart !== this.has(at, k)) this.numbers[at] += apart ? 2 ** k : -(2 ** k);
      }
    }
  }

  /** The car in remote slot `k` at the last rules: V4's incidents since name it by the slot */
  peerAt(k: number): string | null {
    return this.slotWas[k] ?? null;
  }

  private has(at: number, bit: number): boolean {
    return (this.numbers[at] >> bit) % 2 !== 0;
  }
}
