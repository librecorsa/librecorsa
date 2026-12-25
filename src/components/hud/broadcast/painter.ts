/**
 * The broadcast's graphics on a Canvas 2D context: the look chosen, at the moment given, over whatever is under them.
 * The same call draws them on the screen and into a replay clip's frames.
 */
import { BOARD_STEP_S } from "@/lib/broadcast/replay-timing";
import { lowerThirdAt, TITLE_FROM_S, TITLE_S, type BroadcastEvent, type BroadcastPackage } from "@/lib/broadcast/programme";
import * as endurance from "./endurance";
import * as grandPrix from "./grand-prix";
import { Kit, outCubic, outQuint, setStill, type BroadcastFonts, type Ink } from "./kit";
import { slotsOf, type BroadcastMoment, type BroadcastWords, type Scene } from "./scene";
import * as sprint from "./sprint";

const LOOKS = { grandPrix, endurance, sprint } as const;

/** The graphics are drawn for a picture this big, and scaled to the one there is */
const UNITS_W = 1920;
const UNITS_H = 1080;
/** On a small screen they shrink no further than this (px a unit) */
const MIN_SCALE = 0.5;
/** Pixels a unit takes in a picture `w` × `h` big; `px` is how many of those one CSS pixel is */
export const unitPx = (w: number, h: number, px: number) => Math.max(MIN_SCALE * px, Math.min(w / UNITS_W, h / UNITS_H));

/** The page's own fonts, by the names canvas knows them by */
export function pageFonts(): BroadcastFonts {
  const style = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
  const of = (name: string, fallback: string) => style?.getPropertyValue(name).trim() || fallback;
  return {
    display: of("--font-lc-display", "sans-serif"),
    body: of("--font-lc-body", "sans-serif"),
    mono: of("--font-lc-mono", "monospace"),
  };
}

export class BroadcastPainter {
  private readonly kit: Kit;

  constructor(
    private readonly g: Ink,
    fonts: BroadcastFonts,
    private words: BroadcastWords
  ) {
    this.kit = new Kit(g, fonts);
  }

  setWords(words: BroadcastWords): void {
    this.words = words;
  }

  /**
   * Draws them over a picture `w` × `h` pixels big; `px` is how many of those one CSS pixel is, and with `still` nothing
   * slides
   */
  draw(w: number, h: number, look: BroadcastPackage, event: BroadcastEvent, now: BroadcastMoment, px = 1, still = false): void {
    const { g, kit } = this;
    setStill(still);
    const scale = unitPx(w, h, px);
    kit.W = w / scale;
    kit.H = h / scale;
    g.save();
    g.scale(scale, scale);
    g.textBaseline = "alphabetic";
    g.direction = "ltr";
    const board = event.timing.boardAt(now.tS);
    // The timing waits for the title to leave
    const wait = event.fromTheStart ? event.startS + TITLE_S - 0.2 : event.startS - 10;
    const scene: Scene = {
      k: kit,
      event,
      words: this.words,
      now,
      board,
      slot: slotsOf(event, board, now.tS),
      timingIn: outQuint((now.tS - wait) / (BOARD_STEP_S * 2.6)),
      gaugeIn: event.fromTheStart ? outCubic((now.tS - event.startS - TITLE_FROM_S - TITLE_S) / 0.5) : 1,
    };
    const { tower, gauge, lowerThird } = LOOKS[look];
    if (event.timing.isRace) tower(scene);
    else grandPrix.lapTimer(scene);
    gauge(scene);
    const third = lowerThirdAt(event, now.tS, now.focusId, now.focusForS);
    if (third) lowerThird(scene, third);
    g.restore();
  }
}
