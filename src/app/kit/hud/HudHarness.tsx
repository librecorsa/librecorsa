"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { getActiveTrackData } from "@/lib/track-data";
import { activateTrack, DEFAULT_TRACK_ID } from "@/lib/track-registry";
import { onFreeRoamMap } from "@/lib/free-roam";
import { activeStreetEvents } from "@/lib/street-events/data";
import { sprintLive, streetHud, type StreetHudState } from "@/lib/street-events/live";
import { StreetEventsHud } from "@/components/hud/StreetEventsHud";
import { useUiZoom } from "@/lib/ui-zoom";
import { parseGtLikeSettings, type GtLikeSettings } from "@/lib/settings/gt-like-hud";
import { DEFAULT_TINYPEDAL_HUD, parseTinyPedalHud, TINYPEDAL_PARTS, type TinyPedalHudSettings } from "@/lib/settings/tinypedal-hud";
import { DEFAULT_PLAYER_SETTINGS } from "@/lib/settings/player-settings";
import { MultiPageMfd } from "@/components/hud/MultiPageMfd";
import { SplitGaps } from "@/components/hud/SplitGaps";
import { ChallengeTargetPanel } from "@/components/hud/TimingPanels";
import type { TrialUploadState } from "@/lib/net/challenge-upload";
import { HudEditor } from "@/components/hud/HudEditor";
import { FfbMeter } from "@/components/hud/FfbMeter";
import { FinalLapNotice } from "@/components/hud/FinalLapNotice";
import { GridLaunchTip, StartClock } from "@/components/hud/StartCountdown";
import { StartLights } from "@/components/hud/StartLights";
import { startView } from "@/lib/sim/start-reminder";
import type { LiveTunerPatch, PitStrategyState } from "@/types/f1";
import { cleanHudLayoutParts, HUD_PART_IDS, type HudLayoutParts } from "@/lib/settings/hud-parts";
import { useLapDeltaTracker } from "@/components/hud/useLapDelta";
import { HudRunProvider } from "@/components/hud/styles/third-party-parts";
import { HudSkinProvider, skinRootClass, thirdPartySkinOf } from "@/components/hud/styles/third-party-skin";
import { TinyPedalHud, TINYPEDAL_STYLE } from "@/components/hud/styles/TinyPedalHud";
import { IrDashiesHud } from "@/components/hud/styles/IrDashiesHud";
import { RaceVisionHud } from "@/components/hud/styles/RaceVisionHud";
import { HeadToHeadHud } from "@/components/hud/styles/HeadToHeadHud";
import { RetroHud } from "@/components/hud/styles/RetroHud";
import { BlocksHud } from "@/components/hud/styles/BlocksHud";
import { GrandPrixHud } from "@/components/hud/styles/GrandPrixHud";
import { PhoneHud, usePhoneHudLayout, usePhoneLayout } from "@/components/hud/styles/PhoneHud";
import { anchor, buildHudMap, revRangeOf, setActiveHudParts, type HudDesignProps, type HudStyleOptions } from "@/components/hud/styles/hud-style-parts";
import { BladeHud, BLADE_STYLE } from "@/components/hud/styles/BladeHud";
import { TracksideHud, TRACKSIDE_STYLE } from "@/components/hud/styles/TracksideHud";
import { PitWallHud, PIT_WALL_STYLE } from "@/components/hud/styles/PitWallHud";
import { EnduranceHud, ENDURANCE_STYLE } from "@/components/hud/styles/EnduranceHud";
import { RacingLineHud, RACING_LINE_STYLE } from "@/components/hud/styles/RacingLineHud";
import { MinimalHud, MINIMAL_STYLE } from "@/components/hud/styles/MinimalHud";
import { GT_LIKE_STYLE, GtLikeHud } from "@/components/hud/styles/GtLikeHud";
import { GtCountdown } from "@/components/hud/gt-like/GtEvents";
import { WAIT_TICKS } from "@/components/hud/gt-like/countdown";
import { F1LikeHud } from "@/components/hud/styles/F1LikeHud";
import { GT_SIM_STYLE, GtSimHud } from "@/components/hud/styles/GtSimHud";
import { SIM_TELEMETRY_STYLE, SimTelemetryHud } from "@/components/hud/styles/SimTelemetryHud";
import { HudPreview } from "@/components/settings/hud-preview";
import { HUD_LAYOUTS, isHudPreset, ownsNotices, PHONE_HUD_ATTR, showsPhoneHud } from "@/lib/settings/hud-layouts";
import { HUD_SCENARIOS, hudFixture, type HudScenario } from "./hud-fixture";
import { runRoamFixture } from "./roam-fixture";
import { LapSummary } from "@/components/hud/LapSummary";
import { RaceControlBanner } from "@/components/hud/RaceControlBanner";
import { RaceIncidentFeed } from "@/components/hud/RaceIncidentFeed";
import { PitStopOverlay } from "@/components/hud/PitStopOverlay";
import type { LapSummaryData } from "@/lib/sim/lap-types";
import { TouchControls, type TouchCarState } from "@/components/hud/TouchControls";
import { TouchMfdSheet, useTouchMfd } from "@/components/hud/TouchMfd";
import { noticesBesideSheet } from "@/lib/input/touch-mfd";
import { TOUCH_LAYOUTS, TOUCH_LAYOUTS_PEDALS, TOUCH_OPACITY_MIN, TOUCH_SIZE_MAX, TOUCH_SIZE_MIN, type TouchLayout, type TouchLayoutPedals } from "@/lib/settings/player-settings";
import { parseTouchParts, type TouchLayoutParts, type TouchParts } from "@/lib/settings/touch-parts";

/** The layouts this page draws, with the options the in-race HUD gives each */
const STYLES: Record<string, { component: React.FC<HudDesignProps>; options: HudStyleOptions }> = {
  blade: { component: BladeHud, options: BLADE_STYLE },
  trackside: { component: TracksideHud, options: TRACKSIDE_STYLE },
  "pit-wall": { component: PitWallHud, options: PIT_WALL_STYLE },
  endurance: { component: EnduranceHud, options: ENDURANCE_STYLE },
  "racing-line": { component: RacingLineHud, options: RACING_LINE_STYLE },
  bare: { component: MinimalHud, options: MINIMAL_STYLE },
  touring: { component: GtLikeHud, options: GT_LIKE_STYLE },
  formula: { component: F1LikeHud, options: { bottomClearance: 160, mfdFolded: true } },
  "gt-sim": { component: GtSimHud, options: GT_SIM_STYLE },
  "sim-telemetry": { component: SimTelemetryHud, options: SIM_TELEMETRY_STYLE },
  // The third-party layouts, as F1TelemetryHud's HUD_STYLES gives them
  tinypedal: { component: TinyPedalHud, options: TINYPEDAL_STYLE },
  irdashies: { component: IrDashiesHud, options: { bottomClearance: 200, mfdFolded: true } },
  racevision: { component: RaceVisionHud, options: { bottomClearance: 200, mfdFolded: true, topClearance: 80 } },
  h2h: { component: HeadToHeadHud, options: { bottomClearance: 216, mfdFolded: true } },
  retro: { component: RetroHud, options: { bottomClearance: 292, mfdFolded: true, topClearance: 120 } },
  blocks: { component: BlocksHud, options: { bottomClearance: 200, mfdFolded: true, topClearance: 124 } },
  "grand-prix": { component: GrandPrixHud, options: { bottomClearance: 120, mfdFolded: true } },
  // What every layout gives way to on a phone-sized screen (showsPhoneHud); `style=phone` asks for it at any size
  phone: { component: PhoneHud, options: { bottomClearance: 16 } },
};

const DEFAULT_BG = "/press/screenshots/rise-side-by-side.jpg";

interface HarnessQuery {
  style: string;
  scenario: HudScenario;
  bg: string;
  mfd: boolean;
  extras: boolean;
  map: "full" | "local";
  /** `phonemap=1`: the Phone HUD's track map, between the dash and the clock */
  phoneMap: boolean;
  chrome: boolean;
  /** HUD size (Settings > Display > HUD size), 0.75..1.5 */
  size: number;
  /** Moved and resized parts (hud-parts.ts), as the layout editor saves them */
  parts: HudLayoutParts;
  /** The layout editor over the HUD, framing each part it finds */
  edit: boolean;
  /** A force-feedback wheel in use: its meter is drawn where the layout puts it */
  ffb: boolean;
  /** The player's Input trace setting on */
  trace: boolean;
  /** The touch controls over the HUD, as a phone or tablet drives (null: none) */
  touch: TouchQuery | null;
  /**
   * A weekly challenge's time trial panel, its upload line in this state (`trial=uploaded|sending|notEligible|failed|
   * autoOff|notFaster`, `trial=none` without one), and its tuner held as on a fixed-setup week; null: none
   */
  trial: TrialUploadState["state"] | "none" | null;
  /** The GT-Like layout's settings (`gt=revCounter:analog,brakeCue:1`), the rest at their defaults */
  gt: GtLikeSettings;
  /** TinyPedal widget overrides (`tp=all` or `tp=frictionCircle:1,tyrePressure:1,list:both`) */
  tp: TinyPedalHudSettings;
  /** `mfd=open` draws the MFD open; `mfd=radar` open on Info's Radar sheet */
  mfdOpen: boolean;
  /** A race flag up for the player (`flag=blue|blueWarn|lapped`: the blue flag, after its warning, a lapped car ahead) */
  flag: "blue" | "blueWarn" | "lapped" | null;
  /** The post-lap toast for a lap that is this (`lap=delta|pb|invalid|waiting`; null: none) */
  lap: "delta" | "pb" | "invalid" | "waiting" | null;
  /** Race control's banner calling the lap deleted for track limits (`limits=1`) */
  limits: boolean;
  /** The pit pill boxing on the way in, the entry 250 m ahead on the left (`pit=approach`) */
  pit: "approach" | null;
  /** The running lap cut for track limits (`invalid=1`) */
  invalid: boolean;
  /** No lap to compare the running one with yet (`delta=none`) */
  noDelta: boolean;
  /** DRS / X-mode open (`aero=open`) */
  aeroOpen: boolean;
}

const LAP_KINDS = ["delta", "pb", "invalid", "waiting"] as const;

/** The lap the toast shows for `lap=` */
function harnessLap(kind: NonNullable<HarnessQuery["lap"]>): LapSummaryData {
  return {
    lapNumber: 4,
    lapTimeMs: 78_088,
    valid: kind !== "invalid",
    autopilot: false,
    deltaToBestMs: kind === "pb" ? -412 : 1_824,
    isPersonalBest: kind === "pb",
    sectorTimesMs: [24_310, 27_902, 25_876],
    bestSectorTimesMs: [24_402, 27_512, 25_876],
    theoreticalBestMs: 77_790,
    topSpeedKmh: 296,
    avgSpeedKmh: 161,
    fullThrottlePct: 58,
    brakingPct: 14,
    corners: [],
  };
}

/** The time trial panel's upload line for `trial=` */
const TRIAL_UPLOADS: Record<TrialUploadState["state"], TrialUploadState> = {
  sending: { state: "sending" },
  uploaded: { state: "uploaded", place: 3, total: 41 },
  notEligible: { state: "notEligible", reason: "This lap was not driven with the challenge's assists" },
  notFaster: { state: "notFaster" },
  autoOff: { state: "autoOff" },
  failed: { state: "failed", reason: "Couldn't reach the online board, I'll keep trying", waiting: true },
};

/**
 * `touch=1` puts the touch controls over the layout with every driving button a car can show: `car=plain` drops the
 * ERS and active-aero buttons, `gearbox=auto` the shift buttons, `lamps=0` the headlamp. `touchLayout=buttons` and
 * `tilt=1` pick the style; `tsize`, `tinset` and `tlift` are Settings > Controls > Touch's size, distance from edge and
 * height, `topacity` their opacity. `tparts=` takes the layout editor's touch placements (and hidden driving buttons) as
 * saved (touch-parts.ts), or `moved` for a quick check (the pedals and steering bigger and higher, the driving buttons
 * further in).
 */
interface TouchQuery {
  layout: TouchLayout;
  layoutPedals: TouchLayoutPedals;
  tilt: boolean;
  autoGearbox: boolean;
  autoThrottle: boolean;
  autoBrake: boolean;
  plain: boolean;
  lamps: boolean;
  size: number;
  inset: number;
  lift: number;
  opacity: number;
  parts: TouchParts;
}

/** `tparts=moved`: the same placements either way up (the pedals and steering bigger and higher, the buttons in) */
const MOVED_TOUCH: TouchLayoutParts = {
  steer: { x: 3, y: -8, scale: 1.15 },
  pedals: { x: -3, y: -4, scale: 1.2 },
  buttons: { x: -14, y: -13, scale: 1.05 },
  brake: { x: 3, y: -6, scale: 1.2 },
  throttle: { x: -3, y: -6, scale: 1.2 },
  gearButtons: { x: 3, y: -12, scale: 1 },
};

function readTouchParts(raw: string | null): TouchParts {
  if (!raw) return {};
  if (raw === "moved") return { landscape: MOVED_TOUCH, portrait: MOVED_TOUCH };
  try {
    return parseTouchParts(JSON.parse(raw));
  } catch {
    return {};
  }
}

const unit = (raw: string | null, lo: number, hi: number, fallback: number) => {
  const v = Number(raw ?? fallback);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
};

function readTouch(q: URLSearchParams): TouchQuery | null {
  if (q.get("touch") !== "1") return null;
  const layout = q.get("touchLayout") as TouchLayout | null;
  const layoutPedals = q.get("touchLayoutPedals") as TouchLayoutPedals | null;
  return {
    layout: layout && TOUCH_LAYOUTS.includes(layout) ? layout : "sliders",
    layoutPedals: layoutPedals && TOUCH_LAYOUTS_PEDALS.includes(layoutPedals) ? layoutPedals : layout === "buttons" ? "buttons" : "sliders",
    tilt: q.get("tilt") === "1",
    autoGearbox: q.get("gearbox") === "auto",
    autoThrottle: q.get("autoThrottle") === "1",
    autoBrake: q.get("autoBrake") === "1",
    plain: q.get("car") === "plain",
    lamps: q.get("lamps") !== "0",
    size: unit(q.get("tsize"), TOUCH_SIZE_MIN, TOUCH_SIZE_MAX, 1),
    inset: unit(q.get("tinset"), 0, 1, 0),
    lift: unit(q.get("tlift"), 0, 1, 0),
    opacity: unit(q.get("topacity"), TOUCH_OPACITY_MIN, 1, 1),
    parts: readTouchParts(q.get("tparts")),
  };
}

/** The car the harness's touch controls drive: on the move, so a manual car shows its shift buttons */
function touchCar(q: TouchQuery): TouchCarState {
  return {
    hasErs: !q.plain,
    hasAero: !q.plain,
    aeroOpen: false,
    aeroArmed: true,
    boostOn: false,
    boostLocked: false,
    overtake: q.plain ? null : "available",
    gear: 4,
    speedKmh: 180,
    runId: 1,
    lights: false,
  };
}

/**
 * `parts=` takes the saved JSON, or a name for a quick check: `shrunk` (every part at 0.6), `grown` (every part at 1.6),
 * `moved` (every part pulled 6 % towards the middle)
 */
function readParts(raw: string | null): HudLayoutParts {
  if (!raw) return {};
  const all = (f: (id: (typeof HUD_PART_IDS)[number]) => { x: number; y: number; scale: number }) =>
    cleanHudLayoutParts(Object.fromEntries(HUD_PART_IDS.map((id) => [id, f(id)])));
  if (raw === "shrunk") return all(() => ({ x: 0, y: 0, scale: 0.6 }));
  if (raw === "grown") return all(() => ({ x: 0, y: 0, scale: 1.6 }));
  if (raw === "moved")
    return all((id) => ({ x: id.includes("left") ? 6 : id.includes("right") ? -6 : 0, y: id.startsWith("top") ? 6 : id.startsWith("bottom") ? -6 : 0, scale: 1 }));
  try {
    return cleanHudLayoutParts(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** `mfd=open` or `mfd=radar` (the remembered sheet set to Radar, as a player who left it there) */
function readMfdOpen(v: string | null): boolean {
  if (v === "radar") {
    try {
      window.localStorage.setItem("lc.mfd", JSON.stringify({ tab: "info", sheet: "radar" }));
    } catch {
      // No storage: it opens on the first sheet
    }
  }
  return v === "open" || v === "radar";
}

function readQuery(): HarnessQuery {
  const q = new URLSearchParams(window.location.search);
  const scenario = q.get("scenario") as HudScenario | null;
  return {
    style: q.get("style") && STYLES[q.get("style")!] ? q.get("style")! : "blade",
    scenario: scenario && HUD_SCENARIOS.includes(scenario) ? scenario : "race",
    bg: q.get("bg") ?? DEFAULT_BG,
    mfd: q.get("mfd") !== "0",
    mfdOpen: readMfdOpen(q.get("mfd")),
    extras: q.get("extras") === "1",
    map: q.get("map") === "local" ? "local" : "full",
    phoneMap: q.get("phonemap") === "1",
    chrome: q.get("chrome") !== "0",
    size: Math.max(0.75, Math.min(1.5, Number(q.get("size") ?? 1) || 1)),
    parts: readParts(q.get("parts")),
    edit: q.get("edit") === "1",
    ffb: q.get("ffb") === "1",
    trace: q.get("trace") === "1",
    touch: readTouch(q),
    trial: q.get("trial") === "none" || (q.get("trial") ?? "") in TRIAL_UPLOADS ? (q.get("trial") as HarnessQuery["trial"]) : null,
    lap: (LAP_KINDS as readonly string[]).includes(q.get("lap") ?? "") ? (q.get("lap") as HarnessQuery["lap"]) : null,
    limits: q.get("limits") === "1",
    flag: q.get("flag") === "blue" || q.get("flag") === "blueWarn" || q.get("flag") === "lapped" ? (q.get("flag") as HarnessQuery["flag"]) : null,
    pit: q.get("pit") === "approach" ? "approach" : null,
    invalid: q.get("invalid") === "1",
    noDelta: q.get("delta") === "none",
    aeroOpen: q.get("aero") === "open",
    gt: readGtLike(q.get("gt")),
    tp: readTinyPedal(q.get("tp")),
  };
}

/** `tp=all` or `tp=frictionCircle:1,tyrePressure:1,list:both,radarSize:large` */
function readTinyPedal(raw: string | null): TinyPedalHudSettings {
  if (!raw) return DEFAULT_TINYPEDAL_HUD;
  if (raw === "all") {
    return {
      show: Object.fromEntries(TINYPEDAL_PARTS.map((p) => [p, true])) as TinyPedalHudSettings["show"],
      list: "both",
      radarSize: "medium",
    };
  }
  const show: Record<string, boolean> = {};
  const out: Record<string, unknown> = { show };
  for (const pair of raw.split(",")) {
    const [k, v] = pair.split(":");
    if (!k || v === undefined) continue;
    if (k === "list" || k === "radarSize") out[k] = v;
    else show[k] = v === "1" || v === "true";
  }
  return parseTinyPedalHud(out);
}

/** `street=`: a moment of a sprint or a speed trap, as the drive would have it (street-events/runtime.ts) */
function showStreet(kind: string | null): void {
  const sprint = activeStreetEvents()?.sprints[0];
  if (!sprint) return;
  const best = { timeS: 41.386, splits: [10.2, 20.9, 31.4] };
  const last = kind === "last";
  Object.assign(sprintLive, last ? { timeS: 38.952, leftM: 64, turnM: 0, turnDeg: null } : { timeS: 21.384, leftM: 412, turnM: 128, turnDeg: 90 });
  const split = kind === "ahead" ? { index: 1, deltaS: -0.312 } : kind === "behind" || last ? { index: 1, deltaS: 1.204 } : null;
  const shown: Record<string, Partial<StreetHudState>> = {
    start: { sprint: { key: 1, sprint, best, split: null }, notice: { kind: "started", key: 2, sprint, best } },
    trap: { notice: { kind: "trap", key: 2, name: "Midtown", kmh: 143.6, bestKmh: 151.2, newBest: false, autopilot: false } },
    best: { notice: { kind: "trap", key: 2, name: "Midtown", kmh: 163.8, bestKmh: 151.2, newBest: true, autopilot: false } },
    finish: { notice: { kind: "finished", key: 2, name: sprint.name, timeS: 40.974, bestS: 41.386, newBest: true, autopilot: false } },
    ended: { notice: { kind: "ended", key: 2, name: sprint.name, why: "route" } },
  };
  streetHud.set((kind && shown[kind]) || { sprint: { key: 1, sprint, best: kind === "run" ? null : best, split } });
}

/** `gt=revCounter:analog,brakeCue:1,damage:always`: the GT-Like layout's settings, changed from their defaults */
function readGtLike(raw: string | null): GtLikeSettings {
  const out: Record<string, unknown> = {};
  for (const pair of (raw ?? "").split(",")) {
    const [k, v] = pair.split(":");
    if (!k || v === undefined) continue;
    out[k] = v === "1" ? true : v === "0" ? false : v;
  }
  return parseGtLikeSettings(out);
}

/**
 * The HUD test page: one layout over a still game frame, fed a fixed moment of a session (hud-fixture.ts).
 * `?style=blade&scenario=race|practice|gt3|lights|final|start|grid&bg=/path.jpg&mfd=0&extras=1&map=local&chrome=0&ffb=1&trace=1`.
 * `style=` takes any layout id but Minimal (hud-layouts.ts), or `phone`; a phone-sized window draws the Phone HUD for
 * every layout, as the game does.
 * `ffb=1` draws a force-feedback wheel's meter (without it, the HUD is a controller's or the keyboard's), `trace=1`
 * turns the Input trace setting on. The MFD's Pit page takes its choices (pointer, D-pad keys , . − =), and the top
 * centre calls the last lap (`scenario=final`), counts down to an online race's grid (`scenario=start`), or stands
 * on that grid with the launch tip (`scenario=grid`).
 * `size=0.75..1.5` is the HUD size, `parts=shrunk|grown|moved|<json>` the layout editor's moved and resized parts, and
 * `edit=1` puts the layout editor over it. `trial=uploaded|sending|notEligible|failed|autoOff|notFaster|none` draws a
 * weekly challenge's time trial panel with that upload line, and the MFD's tuner held as on a fixed-setup week.
 * `lap=delta|pb|invalid|waiting` draws the post-lap toast (on a phone held sideways, the chip under the timing pod) and
 * `limits=1` race control's banner calling the lap deleted, `flag=blue|blueWarn|lapped` the blue flag (large for its
 * first seconds), after its warning, or a lapped car ahead, `pit=approach` the pit pill after a Box call on the way in.
 * `invalid=1` cuts the running lap for track limits, and `delta=none` draws the HUD before there is a lap to compare with; `aero=open` opens DRS / X-mode.
 * `track=<id>` puts the HUD on that map; on a free-roam one it is drawn as the game draws it there (no lap being timed),
 * its street map round a car in a street, or driving with `drive=50` (roam-fixture.ts).
 * `street=start|run|ahead|behind|last|trap|best|finish|ended` puts one of its sprints or speed traps in the top centre.
 * `chrome=0` drops the page's own switcher, for screenshots; `?previews=1`
 * shows every layout's picker picture instead.
 */
export function HudHarness() {
  const [query, setQuery] = useState<HarnessQuery | null>(null);
  const [previews, setPreviews] = useState(false);
  useEffect(() => {
    setPreviews(new URLSearchParams(window.location.search).get("previews") === "1");
    // The HUD stands on the default circuit (or `track=`), fetched as the game fetches it. Development runs this twice: the first
    // load is overtaken by the second, and only the one still wanted answers
    let wanted = true;
    void activateTrack(new URLSearchParams(window.location.search).get("track") ?? DEFAULT_TRACK_ID, { remember: false }).then(
      () => {
        if (!wanted) return;
        const street = new URLSearchParams(window.location.search).get("street");
        if (street) showStreet(street);
        setQuery(readQuery());
      },
      (err) => wanted && console.error("HUD test: the default circuit didn't load:", err)
    );
    return () => {
      wanted = false;
    };
  }, []);
  if (previews) return <Previews />;
  if (!query) return null;
  return <Harness query={query} onChange={(q) => {
    const next = { ...query, ...q };
    const params = new URLSearchParams({ style: next.style, scenario: next.scenario, mfd: next.mfd ? "1" : "0", extras: next.extras ? "1" : "0", map: next.map });
    if (next.ffb) params.set("ffb", "1");
    if (next.trace) params.set("trace", "1");
    if (next.bg !== DEFAULT_BG) params.set("bg", next.bg);
    window.history.replaceState(null, "", `?${params}`);
    setQuery(next);
  }} />;
}

function Harness({ query, onChange }: { query: HarnessQuery; onChange: (q: Partial<HarnessQuery>) => void }) {
  const track = useMemo(() => getActiveTrackData(1200), []);
  const map = useMemo(() => buildHudMap(track), [track]);
  const fixture = useMemo(() => hudFixture(track, query.scenario), [track, query.scenario]);
  // The Pit page's choices, kept here as the drive's crew would (pit-stop.ts)
  const [strategy, setStrategy] = useState<PitStrategyState | null>(null);
  // A layout that calls race control and the pit entry itself (ownRaceControl, ownPit) reads the notices from the
  // telemetry, as in the race; the others get them in the shared column below
  const phoneSized = usePhoneLayout();
  const phone = query.style === "phone" ||
    (isHudPreset(query.style) ? showsPhoneHud(query.style, { phone: phoneSized, touchControls: Boolean(query.touch) }) : phoneSized);
  const own = phone ? STYLES.phone.options : STYLES[query.style]?.options;
  const ownCalls = ownsNotices(own?.ownRaceControl, undefined);
  const ownPit = ownsNotices(own?.ownPit, undefined);
  // A moment that is a change (an overtake, laps run) draws the frames before it first, in turn, then this one
  const before = fixture.before ?? [];
  const [step, setStep] = useState(0);
  useEffect(() => {
    const frames = fixture.before?.length ?? 0;
    setStep(0);
    if (!frames) return;
    let i = 0;
    const id = window.setInterval(() => {
      i += 1;
      setStep(i);
      if (i >= frames) window.clearInterval(id);
    }, 120);
    return () => window.clearInterval(id);
  }, [fixture]);
  const t = useMemo(() => {
    const frame = step < before.length ? before[step] : fixture.t;
    // What the session gives on a free-roam map: always the out lap, no times and no track limits
    const roam = onFreeRoamMap()
      ? { ...frame, outLap: true, currentLapTimeMs: 0, lastLapTimeMs: null, bestLapTimeMs: null, trackLimits: undefined }
      : frame;
    const now = query.aeroOpen ? { ...roam, activeAeroMode: "X_MODE" as const } : roam;
    let withPit = now.pit && strategy ? { ...now, pit: { ...now.pit, strategy } } : now;
    if (ownCalls && query.limits && withPit.trackLimits) {
      withPit = { ...withPit, trackLimits: { ...withPit.trackLimits, message: { kind: "lap_invalid", text: "Track limits · lap deleted", detail: "Turn 4", atMs: 0 } } };
    }
    if (ownPit && query.pit === "approach" && withPit.pit) {
      const pit = withPit.pit;
      withPit = { ...withPit, pit: { ...pit, phase: "approach", entryM: 250, entrySide: "left", strategy: { ...pit.strategy, boxRequested: true } } };
    }
    const race = withPit.race;
    if (!query.flag || !race) return withPit;
    return {
      ...withPit,
      race: query.flag === "lapped" ? { ...race, lappedAhead: "RUB" } : { ...race, blueFlag: "MUS", blueFlagWarn: query.flag === "blueWarn" || undefined },
    };
  }, [fixture.t, before, step, strategy, query.flag, query.limits, query.pit, query.aeroOpen, ownCalls, ownPit]);
  const onChangePitStrategy = (patch: Partial<PitStrategyState>) =>
    setStrategy((s) => (fixture.t.pit ? { ...(s ?? fixture.t.pit.strategy), ...patch } : s));
  const { tracker } = useLapDeltaTracker(fixture.t, track.totalLengthM);
  useEffect(() => runRoamFixture(new URLSearchParams(window.location.search)), []);
  const startCue = startView(fixture.t.startNotice, { lightsPhase: fixture.t.race?.phase === "lights", launchCue: Boolean(fixture.t.start) });
  const zoom = useUiZoom();
  const frameRef = useRef<HTMLDivElement>(null);
  const [parts, setParts] = useState<HudLayoutParts>(query.parts);
  const [touchParts, setTouchParts] = useState<TouchParts>(query.touch?.parts ?? {});
  // As F1TelemetryHud does: the layout's corner groups read the parts while they render (`anchor`)
  setActiveHudParts(parts, query.edit);
  const phoneLayout = usePhoneHudLayout(frameRef, phone, zoom * query.size, Boolean(query.touch));
  // A touch player's pit and car sheet, opened from the tyre panel as in the game; its choices stick on the page
  const touchMfd = useTouchMfd(frameRef, phone && Boolean(query.touch));
  const [tuned, setTuned] = useState<LiveTunerPatch>({});
  const noticePlace = phoneLayout && touchMfd.box
    ? noticesBesideSheet({ x: touchMfd.frameW / 2, width: phoneLayout.noticeWidth, top: phoneLayout.noticeTop }, touchMfd.box)
    : null;
  // As F1TelemetryHud does: the notices under the Phone HUD drop their blur and take its glass
  useEffect(() => {
    if (!phone) return;
    document.documentElement.setAttribute(PHONE_HUD_ATTR, "");
    return () => document.documentElement.removeAttribute(PHONE_HUD_ATTR);
  }, [phone]);
  const style = phone ? STYLES.phone : STYLES[query.style];
  const gtRing = query.style === "touring" && !phone && query.gt.countdown;
  const Style = style.component;
  const skin = isHudPreset(query.style) ? thirdPartySkinOf(query.style, phone) : null;
  const mfd = query.mfd ? (
    <div data-hud-avoid>
      <MultiPageMfd
        telemetry={t}
        tracker={tracker}
        trackLengthM={track.totalLengthM}
        compound={fixture.compound}
        defaultFolded={!query.mfdOpen && Boolean(style.options.mfdFolded)}
        onChangePitStrategy={onChangePitStrategy}
        radarSheet={query.style === "touring" && query.gt.mfdRadar}
      />
    </div>
  ) : undefined;
  const leftExtra = query.trial ? (
    <ChallengeTargetPanel
      target={{ bestMs: 92_418, leaderMs: 91_377, rank: 3, gapAboveMs: 212 }}
      upload={query.trial === "none" ? null : TRIAL_UPLOADS[query.trial]}
      onPostAgain={() => {}}
      onFlyingLap={() => {}}
      flyingLapKey="L"
    />
  ) : query.extras && fixture.t.race ? (
    <SplitGaps splits={fixture.t.race.splits} variant="panel" />
  ) : null;

  return (
    <div className="fixed inset-0 overflow-hidden bg-lc-void">
      {/* eslint-disable-next-line @next/next/no-img-element -- a still game frame, drawn as is */}
      <img src={query.bg} alt="" className="absolute inset-0 h-full w-full object-cover" />
      {/* Left to right in every language, as the in-race HUD is */}
      <HudSkinProvider skin={skin}>
      <div ref={frameRef} dir="ltr" className={`lc-safe-frame pointer-events-none fixed inset-0 z-20 mx-auto max-w-[calc(100vh*2.4)] select-none p-3 sm:p-4 ${skinRootClass(skin) ?? ""}`}>
        <HudRunProvider t={t}>
          <Style
            t={t}
            deltaS={query.noDelta ? null : fixture.deltaS}
            map={map}
            compound={fixture.compound}
            revRange={revRangeOf(fixture.t)}
            scale={zoom * query.size}
            phoneLayout={phoneLayout}
            phoneMap={query.phoneMap}
            tyreTap={phone && query.touch ? { open: touchMfd.box !== null, toggle: touchMfd.toggle } : undefined}
            trackCode="RWA"
            mfd={phone || query.touch ? undefined : mfd}
            ffb={query.ffb ? <FfbMeter force={0.34} clipping={false} peak={0.78} /> : null}
            lapInvalid={query.invalid}
            towerGaps="interval"
            mapMode={query.map}
            weather={query.scenario === "lights" ? null : fixture.weather}
            leftExtra={leftExtra}
            showDeltaBar={!onFreeRoamMap()}
            showRadar
            showTrace={query.trace}
            cameraMode="chase"
            carId={query.scenario === "gt3" ? "amg-gt3" : "lc26"}
            gtLike={query.gt}
            hudSettings={{ ...DEFAULT_PLAYER_SETTINGS.hud, tinyPedal: query.tp }}
            netStats={fixture.netStats}
            touch={Boolean(query.touch)}
            limiterKey="L"
          />
        </HudRunProvider>
        {touchMfd.box ? (
          <TouchMfdSheet
            mfd={touchMfd}
            t={t.liveTuner ? { ...t, liveTuner: { ...t.liveTuner, ...tuned } } : t}
            onPit={onChangePitStrategy}
            onTune={(patch) => setTuned((was) => ({ ...was, ...patch }))}
          />
        ) : null}
        {/* The top centre's race notices, where the in-race HUD stacks them under the layout's own group */}
        <div
          data-touch-ignore=""
          className="absolute left-1/2 w-max max-w-[calc(100cqw-2rem)] -translate-x-1/2"
          style={phoneLayout ? { top: noticePlace?.top ?? phoneLayout.noticeTop, left: noticePlace?.x, maxWidth: (noticePlace?.width ?? phoneLayout.noticeWidth) / phoneLayout.noticeScale } : { top: 16 + Math.round((style.options.topClearanceFor?.(undefined) ?? style.options.topClearance ?? 0) * zoom * query.size) }}
        >
          <div className={`flex flex-col items-center ${phone ? "gap-1" : "gap-2"}`} style={phoneLayout ? { transformOrigin: "top center", transform: `scale(${phoneLayout.noticeScale})` } : anchor(zoom * query.size, "top center")}>
            {onFreeRoamMap() ? <StreetEventsHud compact={phoneSized} /> : null}
            {/* An online race's grid phase draws the lights' countdown and the launch tip, as the in-race HUD does */}
            {query.scenario === "grid" ? <StartLights race={t.race} ownLightsS={gtRing ? WAIT_TICKS : undefined} /> : null}
            {/* GT-Like's countdown ring, in the gantry's place as the in-race HUD draws it */}
            {gtRing ? <GtCountdown t={t} beeps={false} /> : null}
            {startCue.clock && t.startNotice ? <StartClock notice={t.startNotice} /> : null}
            <FinalLapNotice race={t.race} hold />
            {query.limits && !ownCalls ? (
              <RaceControlBanner
                compact={phoneSized}
                status={{
                  ...t.trackLimits!,
                  message: { kind: "lap_invalid", text: "Track limits · lap deleted", detail: "Turn 4", atMs: 0 },
                }}
                offTrack={false}
                race={Boolean(t.race)}
              />
            ) : null}
            {t.race && !ownCalls ? (
              <RaceIncidentFeed
                compact={phoneSized}
                messages={t.race.raceControl}
                vsc={t.race.vsc}
                yellow={t.race.yellow}
                doubleYellow={t.race.doubleYellow}
                blueFlag={t.race.blueFlag}
                blueFlagWarn={t.race.blueFlagWarn}
                lappedAhead={t.race.lappedAhead}
              />
            ) : null}
            {startCue.tip ? <GridLaunchTip launch={startCue.tip} penalties={t.startNotice?.penalties !== false} /> : null}
            {query.pit === "approach" && t.pit && !ownPit ? (
              <PitStopOverlay
                telemetry={{
                  ...t,
                  pit: { ...t.pit, phase: "approach", entryM: 250, entrySide: "left", strategy: { ...t.pit.strategy, boxRequested: true } },
                }}
                limiterKey="L"
              />
            ) : null}
          </div>
        </div>
      </div>
      </HudSkinProvider>
      {query.touch ? (
        <TouchControls
          layout={query.touch.layout}
          layoutPedals={query.touch.layoutPedals}
          tiltSteer={query.touch.tilt}
          tiltRangeDeg={30}
          autoGearbox={query.touch.autoGearbox}
          autoThrottle={query.touch.autoThrottle}
          autoBrake={query.touch.autoBrake}
          onPause={() => {}}
          onCycleCamera={() => {}}
          showHeadlights={query.touch.lamps}
          headlightsOn={false}
          onToggleHeadlights={() => {}}
          size={query.touch.size}
          inset={query.touch.inset}
          lift={query.touch.lift}
          opacity={query.touch.opacity}
          hudLayout={query.style}
          hudScale={zoom * query.size}
          phoneHud={phone}
          parts={touchParts}
          editing={query.edit}
          car={touchCar(query.touch)}
        />
      ) : null}
      {query.lap ? (
        <LapSummary
          summary={harnessLap(query.lap)}
          onClose={() => {}}
          submitState={query.lap === "waiting" ? "waiting" : "sent"}
          submitError={query.lap === "waiting" ? "The board couldn't be reached. This lap goes up as soon as it can." : null}
        />
      ) : null}
      {query.edit ? (
        <HudEditor
          parts={parts}
          hudRootRef={frameRef}
          onChange={setParts}
          touch={query.touch ? { parts: touchParts, onChange: setTouchParts } : null}
          onDone={() => {}}
          onCancel={() => {
            setParts(query.parts);
            setTouchParts(query.touch?.parts ?? {});
          }}
        />
      ) : null}
      {query.chrome ? (
        <div className="fixed top-1/2 left-1/2 z-50 flex -translate-x-1/2 -translate-y-1/2 flex-wrap items-center gap-2 bg-lc-void/90 p-2 text-[12px] opacity-0 transition-opacity hover:opacity-100">
          {Object.keys(STYLES).map((id) => (
            <button key={id} type="button" onClick={() => onChange({ style: id })} className={`px-2 py-1 ${id === query.style ? "bg-lc-volt text-lc-void" : "text-lc-chalk"}`}>
              {id}
            </button>
          ))}
          {HUD_SCENARIOS.map((s) => (
            <button key={s} type="button" onClick={() => onChange({ scenario: s })} className={`px-2 py-1 ${s === query.scenario ? "bg-lc-chalk text-lc-void" : "text-lc-slate"}`}>
              {s}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Every layout's picker picture, large, to check the drawings */
function Previews() {
  return (
    <div className="fixed inset-0 grid grid-cols-4 content-start gap-4 overflow-y-auto bg-lc-carbon p-6">
      {HUD_LAYOUTS.map((l) => (
        <figure key={l.id} className="flex flex-col gap-1.5">
          <HudPreview preset={l.id} className="w-full" />
          <figcaption className="text-[13px] text-lc-fog">{l.label}</figcaption>
        </figure>
      ))}
    </div>
  );
}
