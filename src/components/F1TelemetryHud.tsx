"use client";

import { ersButtons } from "./hud/ers-buttons";
import { connectedPads, isLikelyWheel } from "@/lib/input/device-input";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { useI18nState } from "@/i18n/runtime";
import type {
  AeroSetupPreset,
  CameraMode,
  CarTelemetry,
  DriverAssistPreset,
  LiveTunerPatch,
  LiveryConfig,
  PitStrategyState,
  TireCompound,
  TyreSetup,
  VehicleModelId,
} from "@/types/f1";
import type { MultiplayerPanelProps } from "./hud/MultiplayerPanel";
import type { ReportProps } from "./hud/ReportDriverDialog";
import type { ResultsExporter } from "./hud/ResultsExportDialog";
import type { HudSettings } from "@/lib/settings/player-settings";
import type { DisplayPanelProps } from "./hud/PauseMenu";
import type { SettingsEnv } from "./settings/env";
import type { ConditionsPanelProps } from "./menu/ConditionsPanel";
import type { SettingsCategory } from "./settings/SettingsScreen";
import type { LeaderboardPanelProps } from "./hud/LeaderboardPanel";
import type { CarId } from "@/lib/cars/car-registry";
import { type BuiltTrackData } from "@/lib/track-data";
import { HUD_TOGGLE_EVENT, keyLabel } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { ChallengeTargetPanel, LapPanel, TimingTower } from "./hud/TimingPanels";
import { StartLights } from "./hud/StartLights";
import { QualifyingClock, QualifyingGrid } from "./hud/QualifyingHud";
import { LaunchCue } from "./hud/LaunchCue";
import { GridLaunchTip, StartClock } from "./hud/StartCountdown";
import { startView } from "@/lib/sim/start-reminder";
import { PauseMenu } from "./hud/PauseMenu";
import { HudEditor } from "./hud/HudEditor";
import { CameraToast } from "./hud/CameraToast";
import { DriveModeToast } from "./hud/DriveModeToast";
import { F12026ChannelsPanel } from "./hud/F12026ChannelsPanel";
import { MultiPageMfd } from "./hud/MultiPageMfd";
import { LapDeltaTracker } from "./hud/useLapDelta";
import { HUD_BRAKE, HUD_GLASS, HUD_INFO, HUD_LBL, HUD_THROTTLE, HUD_YELLOW, aidsActive, raceState } from "./hud/hud-format";
import { Badge } from "./ui/Badge";
import { Button } from "./ui/Button";
import { Icon } from "./ui/icons/Icon";
import { KeyCap, PadGlyph } from "./ui/prompts";
import { HudModeContext, type HudMode } from "./hud/hud-mode";
import { type AeroNotice, aeroNotice, aeroReadout, latestAeroEvent } from "./hud/aero-label";
import { LibreCorsaLogo } from "./ui/LibreCorsaLogo";
import { InputTrace } from "./hud/InputTrace";
import { PedalBars, pedalLayers } from "./hud/PedalBars";
import { ProximityRadar } from "./hud/ProximityRadar";
import { virtualMirrorRect } from "@/lib/render/virtual-mirror";
import { DeltaBar } from "./hud/DeltaBar";
import { SplitGaps } from "./hud/SplitGaps";
import { WeatherBadge, type WeatherHudState } from "./hud/WeatherBadge";
import { FfbMeter } from "./hud/FfbMeter";
import { LapSummary } from "./hud/LapSummary";
import { FpsCounter } from "./hud/FpsCounter";
import { RaceResults } from "./hud/RaceResults";
import { RaceControlBanner } from "./hud/RaceControlBanner";
import { RaceFlagBanner } from "./hud/RaceFlagBanner";
import { directorFlagBanner } from "@/lib/net/steward/race-flags";
import { WatchHud, type WatchHudProps } from "./hud/WatchHud";
import { FinalLapNotice } from "./hud/FinalLapNotice";
import { PitStopOverlay } from "./hud/PitStopOverlay";
import { TyreCallChip } from "./hud/TyreCallChip";
import { QualityNotice } from "./hud/QualityNotice";
import { RaceIncidentFeed } from "./hud/RaceIncidentFeed";
import { DamageWidget } from "./hud/DamageWidget";
import { carClassCode } from "./hud/styles/game-style-parts";
import { DamageAlert, useDamageAlert } from "./hud/DamageAlert";
import { ReplayBar } from "./hud/ReplayBar";
import { ReplayHud } from "./hud/ReplayHud";
import type { ReplayCarView } from "@/lib/sim/replay-view";
import type { ReplayCarOption } from "@/lib/drive-session";
import { TouchControls, type TouchCarState, type TouchControlsProps } from "./hud/TouchControls";
import { getTrackInfo } from "@/lib/track-registry";
import { useInputMode } from "./menu/input-mode";
import { ACTIVE_TRACK_ID } from "@/lib/track-data";
import { BladeHud, BLADE_STYLE } from "./hud/styles/BladeHud";
import { TracksideHud, TRACKSIDE_STYLE } from "./hud/styles/TracksideHud";
import { PitWallHud, PIT_WALL_STYLE } from "./hud/styles/PitWallHud";
import { EnduranceHud, ENDURANCE_STYLE } from "./hud/styles/EnduranceHud";
import { RacingLineHud, RACING_LINE_STYLE } from "./hud/styles/RacingLineHud";
import { MinimalHud, MINIMAL_STYLE } from "./hud/styles/MinimalHud";
import { PHONE_HUD_NOTICES, PhoneHud, usePhoneLayout } from "./hud/styles/PhoneHud";
import { TinyPedalHud, TINYPEDAL_STYLE } from "./hud/styles/TinyPedalHud";
import { IrDashiesHud } from "./hud/styles/IrDashiesHud";
import { RaceVisionHud } from "./hud/styles/RaceVisionHud";
import { HeadToHeadHud } from "./hud/styles/HeadToHeadHud";
import { RetroHud } from "./hud/styles/RetroHud";
import { BlocksHud } from "./hud/styles/BlocksHud";
import { GrandPrixHud } from "./hud/styles/GrandPrixHud";
import { GT_LIKE_STYLE, GtLikeHud } from "./hud/styles/GtLikeHud";
import { pitPanelShown } from "./hud/gt-like/pit-panel";
import { DEFAULT_GT_LIKE_SETTINGS } from "@/lib/settings/gt-like-hud";
import { GtCountdown } from "./hud/gt-like/GtEvents";
import { WAIT_TICKS } from "./hud/gt-like/countdown";
import { F1LikeHud } from "./hud/styles/F1LikeHud";
import { GT_SIM_STYLE, GtSimHud } from "./hud/styles/GtSimHud";
import { switchGtSimList } from "@/lib/settings/gt-sim-hud";
import { HudRunProvider } from "./hud/styles/third-party-parts";
import {
  HudSkinProvider,
  SkinBanner,
  SkinButton,
  SkinPanel,
  SkinTag,
  type SkinTone,
  skinCss,
  skinRootClass,
  thirdPartySkinOf,
} from "./hud/styles/third-party-skin";
import { useUiZoom } from "@/lib/ui-zoom";
import { anchor, buildHudMap, revRangeOf, setActiveHudParts, useLapInvalid, type HudDesignProps, type HudStyleOptions } from "./hud/styles/hud-style-parts";
import { hudPartsKey, withLayoutParts, type HudLayoutParts } from "@/lib/settings/hud-parts";
import type { TouchParts } from "@/lib/settings/touch-parts";
import type { BoardWidgetMode, HudPreset } from "@/lib/settings/player-settings";
import { DEFAULT_HUD_PRESET, ownsNotices, PHONE_HUD_ATTR, showsPhoneHud } from "@/lib/settings/hud-layouts";
import { BoardWidget, useLargeScreen } from "./hud/BoardWidget";
import { PodiumOverlay } from "./hud/PodiumOverlay";
import { PodiumBoard } from "./hud/PodiumBoard";
import type { NextRaceProps } from "./hud/RaceResults";
import type { SupportCardOffer } from "@/components/support/SupportCard";
import type { PodiumUi } from "@/lib/render/podium-shot";
import type { PreRaceShowUi } from "@/lib/render/pre-race-show";
import { PreRaceShow } from "./hud/pre-race/PreRaceShow";
import { RaceBroadcast } from "./hud/RaceBroadcast";
import type { RaceRecord } from "@/lib/sim/race-history";
import { uiViewportWidth } from "@/lib/display/ui-frame";
import { HotHudProvider, LIVE_KEYS, LiveSlot, useHotHud, type HotKeys, type HotLayer } from "./hud/hot-hud";
import { hotHudLayout } from "./hud/hud-struct";
import { TelemetryProvider, useStructGatedTelemetry, useTelemetryContext, useTelemetrySelector } from "./hud/telemetry-context";
import type { HudMap } from "./hud/styles/hud-style-parts";
import type { TrackInfo } from "@/lib/track-registry";

/** A full-screen HUD style and what the shared layer around it does for it */
interface HudStyleDef extends HudStyleOptions {
  component: React.FC<HudDesignProps>;
}

/** The full-screen HUD styles; the corner panels below stand in for a layout id this build lacks */
const HUD_STYLES: Partial<Record<HudPreset, HudStyleDef>> = {
  // The game's own layouts, Blade the default (each file exports its clearances)
  blade: { component: BladeHud, ...BLADE_STYLE },
  trackside: { component: TracksideHud, ...TRACKSIDE_STYLE },
  "pit-wall": { component: PitWallHud, ...PIT_WALL_STYLE },
  endurance: { component: EnduranceHud, ...ENDURANCE_STYLE },
  "racing-line": { component: RacingLineHud, ...RACING_LINE_STYLE },
  bare: { component: MinimalHud, ...MINIMAL_STYLE },
  // Third-party layouts (hud-layouts.ts), recreated from other open-source HUD projects
  tinypedal: { component: TinyPedalHud, ...TINYPEDAL_STYLE },
  irdashies: { component: IrDashiesHud, bottomClearance: 200, ownTrace: true, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownRadar: true },
  racevision: { component: RaceVisionHud, bottomClearance: 200, ownTrace: true, ownsBottomLeft: true, mfdFolded: true, topClearance: 80, ownDeltaBar: true, ownRadar: true },
  h2h: { component: HeadToHeadHud, bottomClearance: 200, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownRadar: true },
  retro: { component: RetroHud, bottomClearance: 292, ownsBottomLeft: true, mfdFolded: true, topClearance: 120, ownDeltaBar: true, ownRadar: true, ownDamage: true },
  blocks: { component: BlocksHud, bottomClearance: 200, ownsBottomLeft: true, mfdFolded: true, topClearance: 124, ownDeltaBar: true, ownRadar: true },
  "grand-prix": { component: GrandPrixHud, bottomClearance: 120, ownsBottomLeft: true, ownTrace: true, mfdFolded: true, ownDeltaBar: true, ownRadar: true },
  // The game's own layouts after a road-racing game's and a Formula game's race screens
  touring: { component: GtLikeHud, ...GT_LIKE_STYLE },
  formula: { component: F1LikeHud, bottomClearance: 160, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownDamage: true },
  // ACC-Like: the game's own layout after a GT3 sim's race screen
  "gt-sim": { component: GtSimHud, ...GT_SIM_STYLE },
};
/** Every preset gives way to the Phone HUD on a phone-sized screen, and the game's own wherever the touch controls are up (`showsPhoneHud`) */
const PHONE_STYLE: HudStyleDef = { component: PhoneHud, bottomClearance: 16 };

const noPodiumTime = () => 0;
/** No touch controls placed yet: one object, so the editor's props hold still */
const NO_TOUCH_PARTS: TouchParts = {};

export interface TelemetrySource {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => CarTelemetry;
}

interface F1TelemetryHudProps extends MultiplayerPanelProps {
  /** What the Settings screen's rows read and change: the pause menu's Quick settings tab draws the same rows */
  settingsEnv?: SettingsEnv;
  track: BuiltTrackData;
  telemetry: CarTelemetry;
  /** Live high-frequency telemetry store; when provided, the HUD subscribes directly without re-rendering its parent */
  telemetrySource?: TelemetrySource;
  aeroPreset: AeroSetupPreset;
  assistPreset: DriverAssistPreset;
  cameraMode: CameraMode;
  /** The seat panel is open: the HUD steps aside, as for the pause menu */
  seatPanel?: boolean;
  /** Player's driver's-eye field of view (vertical °); null = the car's own */
  cockpitFovDeg?: number | null;
  /** The current car's own driver's-eye field of view */
  cockpitFovDefaultDeg?: number;
  onChangeCockpitFov?: (fovDeg: number | null) => void;
  /** Wheel driving without its pedals bound: shows a shortcut to the wheel setup */
  wheelUncalibrated?: boolean;
  tireCompound: TireCompound;
  tyreSetup: TyreSetup;
  defaultTyreSetup: TyreSetup;
  selectedLivery: LiveryConfig;
  showRacingLine: boolean;
  isMuted: boolean;
  boostLatch: boolean;
  showLaunchHint?: boolean;
  /** First-drive hint for the player's input device */
  launchHintText?: string;
  /** Controller button that shows / hides the HUD (RS by default), named in the "HUD hidden" note */
  hudToggleButton?: string;
  mouseSteerEnabled?: boolean;
  /** The mouse works the pedals too (with mouse steering), and whether they wait for the pointer at the middle */
  mousePedalsEnabled?: boolean;
  mousePedalsWaiting?: boolean;
  gamepadAssist?: boolean;
  /** Automatic gearbox (pause menu toggle) */
  autoGearbox?: boolean;
  onSetAutoGearbox?: (enabled: boolean) => void;
  gamepadRumble: boolean;
  aiOpponents: boolean;
  onToggleAiOpponents?: () => void;
  /** AI opponents' skill 0..100 and its setter (pause menu) */
  aiSkill?: number;
  onChangeAiSkill?: (skill: number) => void;
  /** AI race setup and its setter (pause menu) */
  raceSetup?: import("@/lib/sim/race-setup").RaceSetup;
  /** The setup the player's own AI race on track started with (the pause menu's Apply & restart race) */
  appliedRaceSetup?: import("@/lib/sim/race-setup").RaceSetup | null;
  /** The start Restart race gives when the race on track has its own (the weekly race's); absent: the race setup's */
  restartStart?: import("@/lib/sim/race-setup").RaceStartKind;
  onChangeRaceSetup?: (patch: Partial<import("@/lib/sim/race-setup").RaceSetup>) => void;
  carId: CarId;
  vehicleModel: VehicleModelId;
  /** The car's compounds, softest first (`carTyreCompounds`): the pre-race show's tyre cards. Absent: the usual five */
  tyreCompounds?: readonly TireCompound[];
  onChangeCar: (car: CarId) => void;
  onToggleGamepadAssist?: () => void;
  onToggleGamepadRumble: () => void;
  onChangeAeroPreset: (preset: AeroSetupPreset) => void;
  onChangeAssistPreset: (preset: DriverAssistPreset) => void;
  /** The next view in the camera cycle */
  onCycleCamera: () => void;
  /** Directly selects any camera mode (Pause menu / Replay bar) */
  onSelectCamera?: (mode: CameraMode) => void;
  /** Toggles transient Free camera on/off */
  onToggleFreeCamera?: () => void;
  /** Trackside TV in and out (its own key, not in the camera cycle) */
  onToggleTvCamera?: () => void;
  /** Off the track: the crimson edge glow that breathes behind the HUD, which the renderer draws into the frame */
  onOffTrackGlow?: (on: boolean) => void;
  onChangeTireCompound: (compound: TireCompound) => void;
  /** The MFD Pit page's choices: next tyres, repairs, the box call (pit/pit-stop.ts) */
  onChangePitStrategy?: (patch: Partial<PitStrategyState>) => void;
  onChangeTyreSetup: (setup: TyreSetup) => void;
  onChangeLivery: (livery: LiveryConfig) => void;
  onToggleRacingLine: () => void;
  onToggleMute: () => void;
  onToggleAiAutopilot: () => void;
  onToggleXMode: () => void;
  onToggleBoostLatch: () => void;
  /** Use the Overtake earned in a race, or stop using it (a 2026 F1 car) */
  onOvertake?: () => void;
  onChangeLiveTuner?: (patch: LiveTunerPatch) => void;
  /** A time trial holds the live tuner (time-trial-lock.ts): the MFD's dials say so, and only the drive mode moves */
  trialLock?: (import("@/lib/sim/time-trial-lock").TimeTrialLock & { hint: string }) | null;
  onToggleMouseSteer?: () => void;
  onResetCar: (flyingStart: boolean) => void;
  onSelectTurn: (turnNumber: number) => void;
  onHostP2PRoom?: (options?: { code?: string; password?: string }) => string;
  onJoinP2PRoom?: (roomCode: string, password?: string) => void;
  onCreateManualOffer?: () => Promise<string>;
  onAcceptManualOffer?: (offerToken: string) => Promise<string>;
  onAcceptManualAnswer?: (answerToken: string) => Promise<boolean>;
  paused: boolean;
  /** Settings is open over the pause menu: the menu keeps its state but is not drawn under it */
  pauseMenuCovered?: boolean;
  onTogglePause: () => void;
  onOpenControls?: () => void;
  /** Opens Settings over the pause menu on a category (the pause menu's links from Conditions and the Garage) */
  onOpenSettings?: (category?: SettingsCategory, tab?: string) => void;
  /** Weather, time of day and the track's grip, for the pause menu's Conditions tab */
  conditionsPanel?: ConditionsPanelProps;
  onExitToTitle?: () => void;
  /** The music playing, and the pause menu's skip */
  nowPlaying?: NowPlaying | null;
  onSkipTrack?: () => void;
  keyNames?: Partial<Record<"camera" | "freeCamera" | "tvCamera" | "racingLine" | "mute" | "mouseSteer" | "autopilot" | "restart" | "shiftUp" | "shiftDown" | "board" | "headlights" | "pitLimiter", string>>;
  /** The lap board's gear: when it opens (the HUD setting), changed from the board itself; without it, no lap board */
  onChangeBoardWidget?: (mode: BoardWidgetMode) => void;
  /** HUD layout preset, size and optional widgets */
  hud?: HudSettings;
  /** The sim draws the virtual rear-view mirror at the top centre: the notifications there move under it */
  virtualMirror?: boolean;
  /**
   * A scheduled race's rules on the grid until its lights (RaceRulesBanner): in the top-centre column under the start
   * lights, so it stacks below the mirror and the "Race starts in" line instead of covering them. Before the grid, while
   * practising, the "Grid in 30 s" line takes the slot, just above the clock to the lights
   */
  gridRulesBanner?: React.ReactNode;
  /** A career test day's adaptive AI chip (hud/CalibrationChip.tsx), top centre with the other calls */
  careerChip?: React.ReactNode;
  /** Wheel force meter (wheel with force feedback only) */
  ffbMeter?: React.ComponentProps<typeof FfbMeter> | null;
  /** Card after a completed lap */
  lapSummary?: React.ComponentProps<typeof LapSummary> | null;
  /** Incremented whenever a new session or race starts, resetting solo HUD lap counters to Lap 1 */
  sessionSeq?: number;
  /** The results card was closed for this race */
  resultsClosed?: boolean;
  onCloseResults?: () => void;
  onRestartRace?: () => void;
  onWatchReplay?: () => void;
  onOpenReplay?: () => void;
  onBackToLobby?: () => void;
  backToLobbyLabel?: string;
  /** polish:B after the flag: the podium shot (before the table), the player's last races, the next open race */
  raceEnd?: {
    podium: PodiumUi;
    onSkipPodium: () => void;
    /** Seconds the full-screen podium has been up */
    podiumTimeS?: () => number;
    history: readonly RaceRecord[];
    nextRace?: NextRaceProps;
    /** An online race: report another driver */
    report?: ReportProps;
    /** An online race: its results as a file for a league (results-export.ts) */
    exportResults?: ResultsExporter;
    /** The support card on the results (support-card.ts) */
    support?: SupportCardOffer | null;
  };
  /** The career's pre-race show: its scenes, its clock, Skip and Start */
  preRaceShow?: { ui: PreRaceShowUi; timeS: () => number; onNext: () => void; onSkip: () => void; onStart: () => void };
  /** Instant replay in progress: only the transport bar shows */
  replay?: React.ComponentProps<typeof ReplayBar> | null;
  /** Watching a room's race or lobby with no car of its own: the spectator's HUD in place of the driver's */
  watch?: WatchHudProps | null;
  /** The followed car in the replay, for the replay HUD (shown while the replay bar's HUD switch is on) */
  replayView?: ReplayCarView | null;
  /** On-screen pedals and steering (touch screens) */
  touchControls?: TouchControlsProps | null;
  displayPanel?: DisplayPanelProps;
  /** Settings > Display > HUD > Edit layout is open over this HUD: the layout's parts are moved here, then it closes */
  hudEditor?: { onClose: () => void } | null;
  leaderboardPanel?: LeaderboardPanelProps;
  /** Air / track temperature and the track's wetness (weather.ts) */
  weather?: WeatherHudState | null;
  /** The room in the page's invite link: the pause menu opens on it until a peer is connected */
  inviteRoom?: string | null;
  /** polish:A — the time trial's target while the weekly challenge is driven (best, fastest, place) */
  challengeTarget?: import("@/lib/net/challenge-target").ChallengeTarget | null;
  /**
   * A time trial on track: what became of its last lap's upload, Retry / Post for it, and the flying restart with its
   * bound key, in the time trial panel; null outside one
   */
  trialPanel?: {
    upload: import("@/lib/net/challenge-upload").TrialUploadState | null;
    onPostAgain?: () => void;
    onFlyingLap: () => void;
    flyingLapKey: string | null;
    permanent: boolean;
  } | null;
  /** The automatic quality's quiet note (drive-session.ts), a new id each time */
  qualityNotice?: { id: number; kind: "lowered" | "floor" } | null;
  /** `?perf=1`: the session's performance report, for the pause menu to copy or save */
  perfReport?: (() => string) | null;
  /** The bug report's facts, read when it opens (`fromDrive`: from the pause menu, with where the car is) */
  reportFacts?: (fromDrive: boolean) => import("@/lib/diagnostics/report-details").ReportFacts;
  /** The scene's next frame as a picture for a bug report */
  captureScreen?: (maxWidth?: number) => Promise<Blob | null>;
}

/**
 * The HUD's buttons sit over the driving view, where the mouse may be steering: hovering one must not give it the
 * focus (the kit's buttons take it on hover, for menus), or Space, a driving key, would press it
 */
/** The replay HUD for the followed car, named and coloured as the replay bar shows it */
const ReplayHudFor: React.FC<{ view: ReplayCarView; cars: readonly ReplayCarOption[] }> = ({ view, cars }) => {
  const car = cars.find((c) => c.id === view.id);
  return car ? <ReplayHud view={view} label={car.label} color={car.color} /> : null;
};

const keepFocusOffHover = (e: React.PointerEvent<HTMLElement>) => {
  if (document.activeElement === e.currentTarget) e.currentTarget.blur();
};

/**
 * The flaps' notice in the car's era's words (f12026-car): the last DRS detection crossed, or for a 2026 car the last
 * straight coming up or Overtake verdict, each shown for 2.5 s after it happens; and while a press of the flap button
 * waits for the zone, that it will open there
 */
function useAeroNotice(t: CarTelemetry): AeroNotice | null {
  const event = latestAeroEvent(t);
  const key = event ? `${event.kind}@${event.atMs}` : "";
  const [shownKey, setShownKey] = useState("");
  useEffect(() => {
    if (!key) return;
    setShownKey(key);
    const id = window.setTimeout(() => setShownKey(""), 2500);
    return () => window.clearTimeout(id);
  }, [key]);
  if (t.f12026?.drsQueued && t.activeAeroMode !== "X_MODE") return aeroNotice(t.overtakingRules, { kind: "queued" });
  return event && key === shownKey ? aeroNotice(t.overtakingRules, event) : null;
}

/** Which touch driving buttons the car uses and how lit they are, read the way the speed cluster reads them */
function touchCarState(t: CarTelemetry, lights: boolean): TouchCarState {
  const channels = t.f12026;
  const aero = aeroReadout(t);
  const ersCtl = ersButtons(t);
  // TouchControls only branches on |speed| < 5 (offer reverse) and |speed| > 15 (driven off) and gear < 0: bucket them
  // so TouchControls memoization holds across every frame of normal driving instead of re-rendering at 20 Hz.
  const absSpeed = Math.abs(t.speedKmh);
  const speedBand = absSpeed < 5 ? 0 : absSpeed <= 15 ? 10 : 20;
  return {
    hasErs: channels?.hasErs ?? true,
    hasAero: (!channels || channels.hasDrs) && t.overtakingRules !== "none",
    aeroOpen: aero.open,
    // A car without the DRS channel cannot say where the flaps may open: its button never looks unusable
    aeroArmed: aero.armed || !channels,
    boostOn: ersCtl.boostOn,
    boostLocked: ersCtl.boostLocked,
    overtake: ersCtl.overtake,
    gear: t.gear < 0 ? -1 : 1,
    speedKmh: speedBand,
    runId: t.runId ?? 0,
    lights,
  };
}

function touchCarEqual(a: TouchCarState, b: TouchCarState): boolean {
  return (
    a.hasErs === b.hasErs &&
    a.hasAero === b.hasAero &&
    a.aeroOpen === b.aeroOpen &&
    a.aeroArmed === b.aeroArmed &&
    a.boostOn === b.boostOn &&
    a.boostLocked === b.boostLocked &&
    a.overtake === b.overtake &&
    a.gear === b.gear &&
    a.speedKmh === b.speedKmh &&
    a.runId === b.runId &&
    a.lights === b.lights
  );
}

const NOT_CLASSIFIED = { classified: false as const, race: undefined, strikes: 0 };

/** Narrow-selector HudMode provider: re-renders only when race classification changes */
const HudModeProvider: React.FC<{
  baseHidden: boolean;
  resultsAllowed: boolean;
  hudModeRef: React.MutableRefObject<HudMode>;
  children: React.ReactNode;
}> = ({ baseHidden, resultsAllowed, hudModeRef, children }) => {
  const classified = useTelemetrySelector((t) => raceState(t.race).classified);
  const hudMode: HudMode = baseHidden ? "hidden" : classified && resultsAllowed ? "results" : "live";
  hudModeRef.current = hudMode;
  return <HudModeContext.Provider value={hudMode}>{children}</HudModeContext.Provider>;
};

/** Zero-DOM off-track glow sync: subscribes only to the boolean glow state */
const OffTrackGlowSync: React.FC<{
  hidden: boolean;
  onOffTrackGlow?: (on: boolean) => void;
}> = ({ hidden, onOffTrackGlow }) => {
  const offTrackGlow = useTelemetrySelector((t) => Boolean(t.offTrack && t.race?.phase !== "lights" && !hidden));
  useEffect(() => {
    onOffTrackGlow?.(offTrackGlow);
    return () => onOffTrackGlow?.(false);
  }, [offTrackGlow, onOffTrackGlow]);
  return null;
};

/** Narrow-selector DriveModeToast subscriber: re-renders only when drive mode or mode list changes */
const DriveModeToastSlot: React.FC<{ active: boolean }> = ({ active }) => {
  const sel = useTelemetrySelector(
    (t) => {
      const modes = t.liveTuner?.driveModes;
      return {
        mode: t.liveTuner?.driveMode,
        modesKey: modes ? modes.join("\n") : "",
        modes: modes ? [...modes] : undefined,
      };
    },
    (a, b) => a.mode === b.mode && a.modesKey === b.modesKey,
  );
  return <DriveModeToast modes={sel.modes} mode={sel.mode} active={active} />;
};

/** Narrow-selector TouchControls subscriber: re-renders only when TouchCarState fields change */
const TouchControlsSlot: React.FC<{
  touchControls: TouchControlsProps;
  hudLayout: HudPreset;
  hudScale: number;
  phoneHud: boolean;
  parts: TouchParts | undefined;
  editing: boolean;
}> = ({ touchControls, hudLayout, hudScale, phoneHud, parts, editing }) => {
  const touchCar = useTelemetrySelector((t) => touchCarState(t, t.race?.phase === "lights"), touchCarEqual);
  return (
    <div className="pointer-events-auto">
      <TouchControls
        {...touchControls}
        car={touchCar}
        hudLayout={hudLayout}
        hudScale={hudScale}
        phoneHud={phoneHud}
        parts={parts}
        editing={editing}
      />
    </div>
  );
};

/** Narrow-selector RaceResults subscriber: stays dormant with 0 re-renders while driving */
const RaceResultsSlot: React.FC<{
  pageDir: "ltr" | "rtl";
  trackName: string;
  onClose: () => void;
  onRestart?: () => void;
  onWatchReplay?: () => void;
  onBackToLobby?: () => void;
  backLabel?: string;
  raceEnd?: F1TelemetryHudProps["raceEnd"];
}> = ({ pageDir, trackName, onClose, onRestart, onWatchReplay, onBackToLobby, backLabel, raceEnd }) => {
  const sel = useTelemetrySelector(
    (t) => {
      const classified = raceState(t.race).classified;
      if (!classified || !t.race) return NOT_CLASSIFIED;
      return { classified: true as const, race: t.race, strikes: t.trackLimits?.totalStrikes ?? 0 };
    },
    (a, b) => !a.classified && !b.classified,
  );
  if (!sel.classified) return null;
  return (
    <div dir={pageDir} className="pointer-events-auto">
      <RaceResults
        race={sel.race}
        trackName={trackName}
        onClose={onClose}
        onRestart={onRestart}
        onWatchReplay={onWatchReplay}
        onBackToLobby={onBackToLobby}
        backLabel={backLabel}
        trackLimitStrikes={sel.strikes}
        history={raceEnd?.history}
        nextRace={raceEnd?.nextRace}
        report={raceEnd?.report}
        exportResults={raceEnd?.exportResults}
        support={raceEnd?.support}
      />
    </div>
  );
};

/** Scoped proximity radar subscriber: silent while track is clear or under start lights */
const ProximityRadarSlot: React.FC<{ editMode: boolean }> = ({ editMode }) => {
  const { source, fallback } = useTelemetryContext();
  const lightsPhase = useTelemetrySelector((t) => t.race?.phase === "lights");
  if (lightsPhase) return null;
  return (
    <div className="absolute top-[58%] left-1/2 -translate-x-1/2 -translate-y-1/2" style={anchor(undefined, "center")}>
      {/* Nothing is drawn until a car comes within 25 m: with none near, the blips cost no render */}
      <LiveSlot source={source} fallback={fallback} keys={(t) => (t.radar && t.radar.length > 0 ? null : [0])}>
        {(t) => (
          <ProximityRadar
            forceVisible={editMode}
            blips={editMode && (!t.radar || t.radar.length === 0) ? [{ x: 2.2, z: -1.2, yaw: 0, color: "#ef4444" }] : t.radar}
          />
        )}
      </LiveSlot>
    </div>
  );
};

/** Scoped input trace subscriber */
const InputTraceSlot: React.FC<{ style: HudStyleDef | undefined; scale: number; showTrace: boolean }> = ({ style, scale, showTrace }) => {
  const { source, fallback } = useTelemetryContext();
  return (
    <div
      className="absolute bottom-3 left-1/2 -translate-x-1/2 sm:bottom-4"
      style={style ? { bottom: Math.round(style.bottomClearance * scale) } : undefined}
    >
      <div className="flex flex-col items-center gap-2" style={anchor(scale, "bottom center")}>
        {showTrace ? (
          <div className="hidden sm:block">
            {/* The trace takes a sample on every commit: it follows the car itself */}
            <LiveSlot source={source} fallback={fallback} keys={LIVE_KEYS}>
              {(t) => {
                const p = pedalLayers(t);
                return (
                  <InputTrace
                    sample={{
                      throttle: t.throttle,
                      brake: t.brake,
                      steering: t.steering,
                      steerInput: t.steerInput,
                      throttleOut: p.throttleOut,
                      brakeOut: p.brakeOut,
                      ffbClip: p.ffbClip,
                    }}
                    steerLockDeg={t.steerLockDeg}
                    aside={<PedalBars t={t} />}
                  />
                );
              }}
            </LiveSlot>
          </div>
        ) : null}
      </div>
    </div>
  );
};

/** Scoped engineering channels subscriber */
const ChannelsSlot: React.FC = () => {
  const { source, fallback } = useTelemetryContext();
  return (
    <LiveSlot source={source} fallback={fallback} keys={(t) => (t.f12026 ? null : [false])}>
      {(t) =>
        t.f12026 ? (
          <div className="hidden sm:block">
            <F12026ChannelsPanel channels={t.f12026} aero={aeroReadout(t)} aids={aidsActive(t)} />
          </div>
        ) : null
      }
    </LiveSlot>
  );
};

/** Scoped offline race broadcast subscriber */
const RaceBroadcastSlot: React.FC<{
  context: import("@/lib/render/pre-race-show").PreRaceShowUi["context"] | null;
  hudHidden: boolean;
  scale: number;
  layout: HudPreset;
}> = ({ context, hudHidden, scale, layout }) => {
  const { source, fallback } = useTelemetryContext();
  const hudMode = React.useContext(HudModeContext);
  const eligible = useTelemetrySelector((t) => Boolean(t.race && !t.race.multiplayer));
  if (!eligible || hudMode === "results") return null;
  return (
    <LiveSlot source={source} fallback={fallback} keys={LIVE_KEYS}>
      {(t) =>
        t.race ? (
          <RaceBroadcast
            race={t.race}
            context={context}
            shown={hudMode === "live" && !hudHidden && t.race.phase !== "lights"}
            scale={scale}
            layout={layout}
          />
        ) : null
      }
    </LiveSlot>
  );
};

/** Scoped manual start launch checklist subscriber */
const LaunchCueSlot: React.FC<{ scale: number; hudHidden: boolean }> = ({ scale, hudHidden }) => {
  const { source, fallback } = useTelemetryContext();
  return (
    <div className="pointer-events-none absolute top-1/2 end-3 -translate-y-1/2 sm:end-4">
      <div style={anchor(scale, "center right")}>
        {/* The manual start's checklist, while the car waits on the grid holding the clutch */}
        <LiveSlot source={source} fallback={fallback} keys={(t) => (t.start ? null : [false])}>
          {(t) => <LaunchCue telemetry={t} hudHidden={hudHidden} />}
        </LiveSlot>
      </div>
    </div>
  );
};

/** Scoped spectator watch HUD subscriber */
const WatchHudSlot: React.FC<{ pageDir: "ltr" | "rtl"; watch: WatchHudProps }> = ({ pageDir, watch }) => {
  const { source, fallback } = useTelemetryContext();
  return (
    <div dir={pageDir}>
      <LiveSlot source={source} fallback={fallback} keys={LIVE_KEYS}>
        {(t) => <WatchHud {...watch} race={watch.race ? (t.race ?? watch.race) : undefined} />}
      </LiveSlot>
    </div>
  );
};

/** Scoped podium board subscriber (only mounted during podium board stage) */
const PodiumBoardSlot: React.FC<{
  raceEnd: NonNullable<F1TelemetryHudProps["raceEnd"]>;
  trackName: string;
  watchBroadcast: boolean;
}> = ({ raceEnd, trackName, watchBroadcast }) => {
  const race = useTelemetrySelector((t) => t.race);
  if (!race) return null;
  return (
    <PodiumBoard
      race={race}
      context={raceEnd.podium.context ?? null}
      trackName={trackName}
      timeS={raceEnd.podiumTimeS ?? noPodiumTime}
      onClose={watchBroadcast ? undefined : raceEnd.onSkipPodium}
    />
  );
};

/** Narrow-selector bottom-left key hints: subscribes only to Boolean(t.race) for the lap-board key hint */
const KeyHintsSlot: React.FC<{
  scale: number;
  showKeyHints: boolean;
  hasStyle: boolean;
  inputMode: ReturnType<typeof useInputMode>["mode"];
  padFamily: ReturnType<typeof useInputMode>["family"];
  keyNames: F1TelemetryHudProps["keyNames"];
  hasBoardWidget: boolean;
  boardKeyName: string | undefined;
  weather: F1TelemetryHudProps["weather"];
  words: { keyMenu: string; keyCamera: string; keyLine: string; keyRestart: string; keyBoard: string; keyLights: string };
}> = ({ scale, showKeyHints, hasStyle, inputMode, padFamily, keyNames, hasBoardWidget, boardKeyName, weather, words }) => {
  const hasRace = useTelemetrySelector((t) => Boolean(t.race));
  const showBoardKey = hasBoardWidget && !hasRace && Boolean(boardKeyName && boardKeyName !== "—");
  return (
    <div data-hud-floor className="absolute bottom-3 start-3 flex flex-col items-start gap-2 sm:bottom-4 sm:start-4" style={anchor(scale, "bottom left")}>
      {showKeyHints ? (
        <div
          className={`${hasStyle ? "2xl:flex" : "sm:flex"} hidden flex-wrap items-center gap-x-3 gap-y-2 rounded-lc-row py-1.5 pe-3 ps-2 text-[12px] font-bold text-lc-chalk ${HUD_GLASS}`}
        >
          <LibreCorsaLogo variant="mark" className="h-5.5 w-5.5" />
          {inputMode === "pad" ? (
            <span className="inline-flex items-center gap-1.5">
              <PadGlyph button="menu" family={padFamily} />
              {words.keyMenu}
            </span>
          ) : null}
          {(inputMode === "pad"
            ? []
            : [
                ["menu", "ESC", words.keyMenu],
                ["camera", keyNames?.camera ?? "C", words.keyCamera],
                ["line", keyNames?.racingLine ?? "R", words.keyLine],
                ["restart", keyNames?.restart ?? "Bksp", words.keyRestart],
                // The lap board's key, while there is one on screen
                ...(showBoardKey && boardKeyName ? [["board", boardKeyName, words.keyBoard]] : []),
                // Headlights toggle key while dark, lit, or manually overridden
                ...(keyNames?.headlights &&
                keyNames.headlights !== "—" &&
                (weather?.headlightsAutoOn ||
                  weather?.headlightsOn ||
                  (weather?.headlightMode && weather.headlightMode !== "auto"))
                  ? [["lights", keyNames.headlights, words.keyLights]]
                  : []),
              ]
          ).map(([id, k, label]) => (
            <span key={id} className="inline-flex items-center gap-1.5">
              <KeyCap>{k}</KeyCap>
              {label}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
};

/**
 * Isolated subscriber for the active full-screen HUD style (or fallback top-left).
 * Uses `createHudStructGate` for hot-writer layouts (Blade / Phone) and live telemetry for the remaining presets.
 * Receives pre-built static slots (`boardNode`, `targetNode`, `weatherNode`, `mfdNode`, `ffbNode`, `channelsNode`)
 * from `F1TelemetryHud` so low-frequency widgets never re-render on 30 Hz telemetry ticks.
 */
const ActiveStyleSlot: React.FC<{
  hotHud: boolean;
  hotLayer: HotLayer | null;
  lapTracker: LapDeltaTracker;
  layoutParts: HudLayoutParts | undefined;
  editMode: boolean;
  style: HudStyleDef | undefined;
  hudMap: HudMap;
  tireCompound: TireCompound;
  scale: number;
  trackInfo: TrackInfo;
  phone: boolean;
  touch: boolean;
  isThirdParty: boolean;
  mirrorTop: number | null;
  hud: HudSettings | undefined;
  cameraMode: CameraMode;
  carId: CarId;
  peerStats: F1TelemetryHudProps["peerStats"];
  ffbGain: number | null;
  limiterKey: string | undefined;
  weather: F1TelemetryHudProps["weather"];
  ffbNode: React.ReactNode;
  mfdNode: React.ReactNode;
  channelsNode: React.ReactNode;
  weatherNode: React.ReactNode;
  boardNode: React.ReactNode;
  targetNode: React.ReactNode;
}> = ({
  hotHud,
  hotLayer,
  lapTracker,
  layoutParts,
  editMode,
  style,
  hudMap,
  tireCompound,
  scale,
  trackInfo,
  phone,
  touch,
  isThirdParty,
  mirrorTop,
  hud,
  cameraMode,
  carId,
  peerStats,
  ffbGain,
  limiterKey,
  weather,
  ffbNode,
  mfdNode,
  channelsNode,
  weatherNode,
  boardNode,
  targetNode,
}) => {
  setActiveHudParts(layoutParts, editMode);
  const { source, fallback } = useTelemetryContext();
  const telemetry = useStructGatedTelemetry(hotHud);
  const renderedDeltaS = telemetry.outLap ? null : lapTracker.delta(telemetry);
  const deltaS = hotLayer ? hotLayer.ctx.deltaS : renderedDeltaS;
  const renderedLapInvalid = useLapInvalid(telemetry);
  const lapInvalid = hotLayer ? hotLayer.ctx.lapInvalid : renderedLapInvalid;
  const race = telemetry.race;
  const lightsPhase = race?.phase === "lights";
  const showDelta = Boolean(hud?.deltaBar && !phone && !lightsPhase);
  const showRadar = hud?.radar !== false && !lightsPhase;
  const splitsNode =
    hud?.splitGaps !== false && !isThirdParty && !phone && !lightsPhase && !style?.ownSplits && race?.phase === "racing" ? (
      <LiveSlot source={source} fallback={fallback} keys={LIVE_KEYS}>
        {(t) => <SplitGaps splits={t.race?.splits} variant="panel" />}
      </LiveSlot>
    ) : null;
  const damage = race?.damage ?? telemetry.practiceDamage;
  const carClass = carClassCode(telemetry);
  const damageNode =
    damage && (!style?.ownDamage || touch) ? (
      <DamageWidget damage={damage} carClass={carClass} />
    ) : damage && style?.ownDamage ? (
      <div className="hidden compact:block">
        <DamageWidget damage={damage} carClass={carClass} />
      </div>
    ) : null;
  const activeTarget = !race ? targetNode : null;
  const activeBoard = !race ? boardNode : null;
  const leftNode =
    splitsNode || damageNode || activeTarget || activeBoard ? (
      <>
        {splitsNode}
        {damageNode}
        {activeTarget}
        {activeBoard}
      </>
    ) : null;
  const activeWeather = !lightsPhase ? weatherNode : null;

  if (style) {
    return (
      <style.component
        t={telemetry}
        deltaS={deltaS}
        map={hudMap}
        compound={tireCompound}
        revRange={revRangeOf(telemetry)}
        scale={scale}
        trackCode={trackInfo.country.slice(0, 3).toUpperCase()}
        ffb={ffbNode}
        mfd={phone || touch ? undefined : mfdNode}
        channels={phone || touch ? undefined : channelsNode}
        touch={touch}
        topInset={mirrorTop ?? undefined}
        lapInvalid={lapInvalid}
        towerGaps={hud?.towerGaps}
        mapMode={hud?.mapMode}
        leftExtra={leftNode}
        rightExtra={isThirdParty ? null : activeWeather}
        weather={!lightsPhase ? (weather ?? null) : null}
        showDeltaBar={showDelta}
        showRadar={showRadar}
        showTrace={hud?.inputTrace === true}
        cameraMode={cameraMode}
        carId={carId}
        gtLike={hud?.gtLike}
        netStats={race?.multiplayer ? peerStats : undefined}
        hudSettings={hud}
        ffbGain={ffbGain}
        limiterKey={limiterKey}
      />
    );
  }

  return (
    /* Fallback top-left: timing tower (race) and lap timing */
    <div className="absolute top-3 start-3 flex flex-col gap-2 sm:top-4 sm:start-4" style={anchor(scale, "top left")}>
      {race ? <TimingTower race={race} trackCode={trackInfo.country.slice(0, 3).toUpperCase()} gaps={hud?.towerGaps} /> : null}
      <LapPanel telemetry={telemetry} deltaS={deltaS} lapInvalid={lapInvalid} />
      {leftNode}
      {activeWeather}
    </div>
  );
};

/**
 * Isolated subscriber for the live top-center alert stack.
 * Struct-gated so pure driving ticks never re-render the stack container; dynamic leaves (`StartLights`,
 * `RaceControlBanner`, `RaceFlagBanner`, `PitStopOverlay`, `TyreCallChip`, `DeltaBar`, `GtCountdown`, mouse-steer)
 * subscribe through `LiveSlot`. Static slots (`menuButton`, `qualityNotice`, `gridRulesBanner`, `careerChip`) are
 * passed in from `F1TelemetryHud` and bail out with zero re-renders.
 */
const TopCenterAlerts: React.FC<{
  hotHud: boolean;
  hotLayer: HotLayer | null;
  lapTracker: LapDeltaTracker;
  layoutParts: HudLayoutParts | undefined;
  editMode: boolean;
  phone: boolean;
  preset: HudPreset;
  style: HudStyleDef | undefined;
  thirdPartySkin: ReturnType<typeof thirdPartySkinOf>;
  isThirdParty: boolean;
  hud: HudSettings | undefined;
  gtLike: NonNullable<HudSettings["gtLike"]>;
  gtRing: boolean;
  ownCalls: boolean;
  styleOwnPit: boolean;
  mirrorTop: number | null;
  scale: number;
  hudHidden: boolean;
  tireCompound: TireCompound;
  tyreCompounds: F1TelemetryHudProps["tyreCompounds"];
  weatherWaterMm: number | undefined;
  limiterKey: string | undefined;
  showLaunchHint: boolean;
  launchHintText: string;
  wheelUncalibrated: boolean;
  onOpenControls: F1TelemetryHudProps["onOpenControls"];
  mouseSteerEnabled: boolean;
  mousePedalsEnabled: boolean;
  mousePedalsWaiting: boolean;
  mouseSteerLabel: string;
  words: { calibratePedals: string; holdForLightsOut: string };
  menuButton: React.ReactNode;
  qualityNotice: React.ReactNode;
  gridRulesBanner: React.ReactNode;
  careerChip: React.ReactNode;
}> = ({
  hotHud,
  hotLayer,
  lapTracker,
  layoutParts,
  editMode,
  phone,
  preset,
  style,
  thirdPartySkin,
  isThirdParty,
  hud,
  gtLike,
  gtRing,
  ownCalls,
  styleOwnPit,
  mirrorTop,
  scale,
  hudHidden,
  tireCompound,
  tyreCompounds,
  weatherWaterMm,
  limiterKey,
  showLaunchHint,
  launchHintText,
  wheelUncalibrated,
  onOpenControls,
  mouseSteerEnabled,
  mousePedalsEnabled,
  mousePedalsWaiting,
  mouseSteerLabel,
  words,
  menuButton,
  qualityNotice,
  gridRulesBanner,
  careerChip,
}) => {
  setActiveHudParts(layoutParts, editMode);
  const { source, fallback } = useTelemetryContext();
  const telemetry = useStructGatedTelemetry(true);
  const live = (keys: HotKeys, render: (t: CarTelemetry) => React.ReactNode) => (
    <LiveSlot source={source} fallback={fallback} keys={keys}>
      {render}
    </LiveSlot>
  );

  const race = telemetry.race;
  const lightsPhase = race?.phase === "lights";
  const rollingPhase = Boolean(race?.phase === "racing" && race.rollingFormation);
  const showDelta = Boolean(hud?.deltaBar && !phone && !lightsPhase);
  const aeroNoticeNow = useAeroNotice(telemetry);
  const damage = race?.damage ?? telemetry.practiceDamage;
  const carClass = carClassCode(telemetry);
  const damageAlert = useDamageAlert(damage, telemetry.runId ?? 0, lightsPhase || editMode);
  const pedalsNotice =
    wheelUncalibrated &&
    !race &&
    (telemetry.drivingInput === "wheel" || (telemetry.drivingInput === undefined && connectedPads().some(isLikelyWheel)));
  const startNotice = telemetry.startNotice;
  const startCue = startView(startNotice, { lightsPhase, launchCue: Boolean(telemetry.start) });
  const throttleCue = startCue.throttle;

  const topClearance = phone
    ? 0
    : thirdPartySkin === "irdashies"
      ? showDelta
        ? 52
        : 0
      : thirdPartySkin === "h2h"
        ? race && showDelta
          ? 56
          : 0
        : thirdPartySkin === "retro"
          ? showDelta
            ? 120
            : 0
          : thirdPartySkin === "blocks"
            ? lightsPhase
              ? 52
              : showDelta
                ? 124
                : 52
            : lightsPhase && style?.topClearanceInLights !== undefined
              ? style.topClearanceInLights
              : style?.topClearanceFor
                ? style.topClearanceFor(hud)
                : !hud?.deltaBar && style?.topClearanceWithoutDelta !== undefined
                  ? style.topClearanceWithoutDelta
                  : (style?.topClearance ?? 0);

  const aeroSkinTone: SkinTone =
    aeroNoticeNow?.tone === "good"
      ? "gain"
      : aeroNoticeNow?.tone === "warn"
        ? "caution"
        : aeroNoticeNow?.tone === "bad"
          ? "loss"
          : aeroNoticeNow?.tone === "info" || aeroNoticeNow?.tone === "best"
            ? "info"
            : "default";

  return (
    <div
      data-touch-ignore=""
      className={`absolute left-1/2 w-max max-w-[calc(100cqw-2rem)] -translate-x-1/2 ${phone ? PHONE_HUD_NOTICES : "top-4"}`}
      style={
        mirrorTop !== null
          ? { top: `calc(${mirrorTop + Math.round(topClearance * scale)}px - env(safe-area-inset-top, 0px))` }
          : topClearance
            ? { top: `${16 + Math.round(topClearance * scale)}px` }
            : undefined
      }
    >
      <div className={`flex flex-col items-center ${phone ? "gap-1" : "gap-2"}`} style={anchor(scale, "top center")}>
        {/* The touch controls carry their own pause button */}
        {menuButton}
        {/* The gantry counts down and a rolling start shows the pace speed: live while either runs, idle otherwise */}
        {live(
          (t) => (t.race && (t.race.phase === "lights" || t.race.rollingFormation) ? null : [Boolean(t.race), t.race?.phase, t.startReactionMs]),
          (t) => <StartLights race={t.race} speedKmh={t.speedKmh} reactionMs={t.startReactionMs} ownLightsS={gtRing ? WAIT_TICKS : undefined} />,
        )}
        {/* GT-Like's countdown ring in the gantry's place, the grid and launch notices under it */}
        {gtRing
          ? live(
              (t) => (t.race?.phase === "lights" ? null : [Boolean(t.race), t.race?.phase]),
              (t) => <GtCountdown t={t} beeps={gtLike.countdownBeeps} />,
            )
          : null}
        {gridRulesBanner}
        {telemetry.qualifying ? <QualifyingClock q={telemetry.qualifying} /> : null}
        {/* The clock to a scheduled race's lights while the player waits for its grid (cleared with the other panels) */}
        {startCue.clock && startNotice && !hudHidden ? <StartClock notice={startNotice} /> : null}
        {/* The grid qualifying set, while it stands before the first red light */}
        {lightsPhase && race?.qualifying && race.countdownS ? <QualifyingGrid rows={race.qualifying} /> : null}
        {/* The ±1 s ribbon sits under every preset except the Phone HUD, whose gear and speed own this spot, and the
            layouts that show the delta up here themselves */}
        {hud?.deltaBar && !phone && !style?.ownDeltaBar && !lightsPhase && !rollingPhase
          ? hotHud
            ? <DeltaBar deltaS={hotLayer ? hotLayer.ctx.deltaS : null} runId={telemetry.runId ?? 0} />
            : live(LIVE_KEYS, (t) => <DeltaBar deltaS={t.outLap ? null : lapTracker.delta(t)} runId={t.runId ?? 0} />)
          : null}
        {/* The race's last lap, called as the leader starts it (mounted through the lights, which arm it) */}
        {race ? <FinalLapNotice race={race} /> : null}
        {!lightsPhase && !ownCalls
          ? live(
              // An excursion under judgement, or a place owed back, counts down; the strike card itself does not
              (t) =>
                t.trackLimits?.pending || t.race?.giveBack
                  ? null
                  : [t.offTrack, Boolean(t.race), Boolean(t.race?.yellow || t.race?.vsc), t.trackLimits?.warnings, t.trackLimits?.strikesPerPenalty, t.trackLimits?.penaltyS],
              (t) => (
                <RaceControlBanner
                  status={t.trackLimits}
                  offTrack={t.offTrack}
                  race={Boolean(t.race)}
                  yellow={Boolean(t.race?.yellow || t.race?.vsc)}
                  yellowGiveBack={t.race?.giveBack}
                />
              ),
            )
          : null}
        {/* A room's race director's flag over the race, and a drive-through or stop-go to serve (its speed moves) */}
        {!lightsPhase && race ? live(LIVE_KEYS, (t) => (t.race ? <RaceFlagBanner race={t.race} speedKmh={t.speedKmh} /> : null)) : null}
        {!lightsPhase && telemetry.pit && !styleOwnPit
          ? live(LIVE_KEYS, (t) => {
              const gtPitPanel = !phone && preset === "touring" && gtLike.pitPanel && pitPanelShown(t);
              return t.pit && !gtPitPanel ? <PitStopOverlay telemetry={t} limiterKey={limiterKey} /> : null;
            })
          : null}
        {/* The player's tyre call when the road asks for another tyre (playtest 4 Dec 2026, #5) */}
        {!lightsPhase
          ? live(LIVE_KEYS, (t) => <TyreCallChip telemetry={t} compound={tireCompound} waterMm={weatherWaterMm} compounds={tyreCompounds} />)
          : null}
        {careerChip}
        {!lightsPhase && race && !ownCalls ? (
          <RaceIncidentFeed
            messages={race.raceControl}
            yellow={race.yellow && !directorFlagBanner(race.raceFlag)}
            doubleYellow={race.doubleYellow}
            blueFlag={race.blueFlag}
            blueFlagWarn={race.blueFlagWarn}
            lappedAhead={race.lappedAhead}
            vsc={race.vsc}
          />
        ) : null}
        {!lightsPhase ? <DamageAlert event={damageAlert} carClass={carClass} /> : null}
        {aeroNoticeNow ? (
          isThirdParty ? (
            <SkinBanner
              role="status"
              tone={aeroSkinTone}
              cut="sm"
              className="inline-flex min-h-10 items-center gap-2.5 py-1 pe-4 ps-2.5"
            >
              <SkinTag
                tone={aeroSkinTone}
                filled={aeroNoticeNow.variant === "solid"}
                className="px-2 py-0.5 text-[11px] font-bold uppercase"
              >
                {aeroNoticeNow.icon ? <Icon name={aeroNoticeNow.icon} size="xs" /> : null}
                {aeroNoticeNow.badge}
              </SkinTag>
              <span className="text-[15px] font-bold">{aeroNoticeNow.text}</span>
            </SkinBanner>
          ) : (
            <div role="status" className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1 pe-4 ps-2 text-lc-chalk ${HUD_GLASS}`}>
              <Badge tone={aeroNoticeNow.tone} variant={aeroNoticeNow.variant} size="lg" icon={aeroNoticeNow.icon}>
                {aeroNoticeNow.badge}
              </Badge>
              <span className="lc-disp text-[16px]">{aeroNoticeNow.text}</span>
            </div>
          )
        ) : null}
        {/* Under the driving notices in the same column: stacked, never over them */}
        {qualityNotice}
        {showLaunchHint && !race ? (
          isThirdParty ? (
            <SkinBanner cut="sm" className="inline-flex min-h-10 items-center gap-2.5 py-1.5 pe-4 ps-3">
              <Icon name="play" size="xs" />
              <span className="text-[13px] font-semibold sm:text-[14px]">{launchHintText}</span>
            </SkinBanner>
          ) : (
            <div className={`inline-flex min-h-10 items-center gap-2.5 rounded-lc-row py-1.5 pe-4 ps-3 ${HUD_GLASS}`}>
              <Icon name="play" size="xs" className="text-lc-volt" />
              <span className="lc-title text-[13px] text-lc-chalk sm:text-[14px]">{launchHintText}</span>
            </div>
          )
        ) : null}
        {pedalsNotice ? (
          <span className="pointer-events-auto">
            {isThirdParty ? (
              <SkinButton
                onClick={() => onOpenControls?.()}
                onPointerEnter={keepFocusOffHover}
                className="h-9 gap-2 px-3.5 text-[12px] font-semibold"
              >
                <Icon name="warning" size="xs" className={skinCss.inkCaution} />
                {words.calibratePedals}
              </SkinButton>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="warning" className="text-lc-caution" />}
                onClick={() => onOpenControls?.()}
                onPointerEnter={keepFocusOffHover}
              >
                {words.calibratePedals}
              </Button>
            )}
          </span>
        ) : null}
        {startCue.tip ? <GridLaunchTip launch={startCue.tip} penalties={startNotice?.penalties !== false} /> : null}
        {throttleCue ? (
          isThirdParty ? (
            <SkinBanner cut="sm" className="inline-flex h-10 items-center gap-2.5 pe-4 ps-3">
              <Icon name="play" size="xs" />
              <span className="text-[13px] font-semibold sm:text-[14px]">
                {words.holdForLightsOut}
              </span>
            </SkinBanner>
          ) : (
            <div className={`inline-flex h-10 items-center gap-2.5 rounded-lc-row pe-4 ps-3 ${HUD_GLASS}`}>
              <Icon name="play" size="xs" className="text-lc-volt" />
              <span className="lc-title text-[13px] text-lc-chalk sm:text-[14px]">
                {words.holdForLightsOut}
              </span>
            </div>
          )
        ) : null}
        {mouseSteerEnabled
          ? live(LIVE_KEYS, (t) => {
              const mousePedal = mousePedalsEnabled ? t.throttle - t.brake : 0;
              return isThirdParty ? (
                <SkinPanel cut="sm" innerClassName="flex flex-col items-center gap-1.5 px-4 py-2">
                  <span className={`text-[10px] font-bold uppercase ${mousePedalsWaiting ? skinCss.inkCaution : skinCss.inkInfo}`}>
                    {mouseSteerLabel}
                  </span>
                  <span className="flex items-center gap-2.5">
                    <span className={`relative h-2 w-44 overflow-hidden ${skinCss.bgDeep} ${skinCss.radiusSm}`}>
                      <span className={`absolute inset-y-0 left-1/2 w-px ${skinCss.fillDim}`} />
                      <span
                        className={`absolute inset-y-0 w-2.5 -translate-x-1/2 ${skinCss.radiusSm} ${skinCss.fillInfo}`}
                        style={{ left: `${50 + t.steering * 48}%` }}
                      />
                    </span>
                    {mousePedalsEnabled ? (
                      <span className={`relative h-7 w-2 overflow-hidden ${skinCss.bgDeep} ${skinCss.radiusSm}`}>
                        <span
                          className={`absolute inset-x-0 bottom-1/2 h-1/2 origin-bottom ${skinCss.fillGain}`}
                          style={{ transform: `scaleY(${Math.max(0, mousePedal)})` }}
                        />
                        <span
                          className={`absolute inset-x-0 top-1/2 h-1/2 origin-top ${skinCss.fillLoss}`}
                          style={{ transform: `scaleY(${Math.max(0, -mousePedal)})` }}
                        />
                        <span className={`absolute inset-x-0 top-1/2 h-px ${skinCss.fillDim}`} />
                      </span>
                    ) : null}
                  </span>
                </SkinPanel>
              ) : (
                <div className={`flex flex-col items-center gap-1.5 rounded-lc-tile px-4 py-2 ${HUD_GLASS}`}>
                  <span className={HUD_LBL} style={{ color: mousePedalsWaiting ? HUD_YELLOW : HUD_INFO }}>
                    {mouseSteerLabel}
                  </span>
                  <span className="flex items-center gap-2.5">
                    <span className="relative h-2 w-44 overflow-hidden rounded-full bg-lc-titanium">
                      <span className="absolute inset-y-0 left-1/2 w-px bg-lc-chalk/40" />
                      {/* Moved by transform, so the steering dot doesn't lay out every tick */}
                      <span className="absolute inset-0" style={{ transform: `translateX(${t.steering * 48}%)` }}>
                        <span className="absolute inset-y-0 left-1/2 w-2.5 -translate-x-1/2 rounded-full" style={{ backgroundColor: HUD_INFO }} />
                      </span>
                    </span>
                    {/* The mouse pedals: throttle fills up from the middle line, brake down, scaled so nothing lays out */}
                    {mousePedalsEnabled ? (
                      <span className="relative h-7 w-2 overflow-hidden rounded-full bg-lc-titanium">
                        <span
                          className="absolute inset-x-0 bottom-1/2 h-1/2 origin-bottom"
                          style={{ backgroundColor: HUD_THROTTLE, transform: `scaleY(${Math.max(0, mousePedal)})` }}
                        />
                        <span
                          className="absolute inset-x-0 top-1/2 h-1/2 origin-top"
                          style={{ backgroundColor: HUD_BRAKE, transform: `scaleY(${Math.max(0, -mousePedal)})` }}
                        />
                        <span className="absolute inset-x-0 top-1/2 h-px bg-lc-chalk/40" />
                      </span>
                    ) : null}
                  </span>
                </div>
              );
            })
          : null}
      </div>
    </div>
  );
};

/**
 * LibreCorsa In-Race Telemetry HUD: timing tower & lap delta top-left, start gantry and race control
 * alerts top-centre, GPS circuit map top-right, 4-corner tyre matrix bottom-left, MoTeC speed cluster bottom-right.
 */
export const F1TelemetryHud: React.FC<F1TelemetryHudProps> = (props) => {
  const {
    track,
    telemetrySource,
    tireCompound,
    cameraMode,
    showLaunchHint = false,
    launchHintText: launchHintProp,
    mouseSteerEnabled = false,
    mousePedalsEnabled = false,
    mousePedalsWaiting = false,
    gamepadAssist = true,
    paused,
    onCycleCamera,
  } = props;
  const tx = useTranslations("game");
  const th = useTranslations("hud.hiddenNote");
  // The race HUD keeps its layout in every language; panels that read like a page (results) follow the language
  const pageDir = useI18nState().dir;
  // Read once per language: the HUD shell stays out of the 30 Hz telemetry loop
  const words = useMemo(
    () => ({
      launchDefault: tx("simulator.launchKey", { key: "W" }),
      menu: tx("telemetryHud.menu"),
      calibratePedals: tx("telemetryHud.calibratePedals"),
      holdForLightsOut: tx("telemetryHud.holdForLightsOut"),
      keyMenu: tx("telemetryHud.keyMenu"),
      keyCamera: tx("telemetryHud.keyCamera"),
      keyLine: tx("telemetryHud.keyLine"),
      keyRestart: tx("telemetryHud.keyRestart"),
      keyBoard: tx("telemetryHud.keyBoard"),
      keyLights: tx("telemetryHud.keyLights"),
      replay: tx("telemetryHud.replay"),
    }),
    [tx]
  );
  const launchHintText = launchHintProp ?? words.launchDefault;

  const hud = props.hud;
  const preset = hud?.preset ?? DEFAULT_HUD_PRESET;
  const touch = Boolean(props.touchControls);
  // The Phone HUD on a phone-sized screen, and for the game's own presets wherever the touch pads are up; a third-party
  // layout keeps its look on a tablet and steps out of the pads' way itself (`touch`)
  const phone = showsPhoneHud(preset, { phone: usePhoneLayout(), touchControls: touch });
  /**
   * The layouts the hot writer draws (hot-hud.tsx): their numbers are written straight into their leaves at the
   * telemetry's rate, while every other layout subscribes inside its own `ActiveStyleSlot` subtree so this shell and
   * its static overlays never re-render on 30 Hz telemetry commits.
   */
  const hotHud = hotHudLayout(preset, phone) && Boolean(telemetrySource);

  const inviteRoom = props.inviteRoom ?? null;
  // An invite link opens the multiplayer panel on the first pause only
  const [inviteUsed, setInviteUsed] = useState(false);
  useEffect(() => {
    if (paused) setInviteUsed(true);
  }, [paused]);
  const { mode: inputMode, family: padFamily } = useInputMode();
  const lapTracker = useMemo(() => new LapDeltaTracker(track.totalLengthM), [track.totalLengthM]);
  useEffect(() => {
    if (hotHud) return;
    if (telemetrySource) {
      const update = () => {
        const t = telemetrySource.getSnapshot();
        if (!t.outLap) lapTracker.update(t);
      };
      update();
      return telemetrySource.subscribe(update);
    }
    if (!props.telemetry.outLap) lapTracker.update(props.telemetry);
  }, [hotHud, telemetrySource, lapTracker, props.telemetry]);
  // The writer keeps the delta and the lap's verdict moving between renders; without one they come from the active slot
  const initialTelemetry = telemetrySource ? telemetrySource.getSnapshot() : props.telemetry;
  const hotLayer = useHotHud(telemetrySource, hotHud, lapTracker, initialTelemetry);
  const hudMap = useMemo(() => buildHudMap(track), [track]);
  // While the phone HUD is up the notices lose their blur too (HUD_GLASS), some of which render outside this tree
  useEffect(() => {
    if (!phone) return;
    const root = document.documentElement;
    root.setAttribute(PHONE_HUD_ATTR, "");
    return () => root.removeAttribute(PHONE_HUD_ATTR);
  }, [phone]);
  // The lap board is for large screens only: not mounted below 1280 × 720
  const largeScreen = useLargeScreen();
  // The mouse-steer key as bound, named as printed on this keyboard
  useKeyLayout();
  const mouseSteerKey = keyLabel(props.displayPanel?.settings.keys.mouseSteer[0] ?? "KeyV");
  const mouseSteerLabel = useMemo(
    () =>
      mousePedalsWaiting
        ? tx("telemetryHud.mousePedalsCentre")
        : tx(mousePedalsEnabled ? "telemetryHud.mouseDriving" : "telemetryHud.mouseSteering", { key: mouseSteerKey }),
    [tx, mouseSteerKey, mousePedalsEnabled, mousePedalsWaiting]
  );
  // Under the virtual mirror's strip (its rect is shared with the renderer), with a little air
  // The renderer draws the mirror into this rect; the HUD frames it and starts the top-centre column under it
  const mirrorRect = props.virtualMirror && !phone && typeof window !== "undefined" ? virtualMirrorRect(uiViewportWidth(), window.innerHeight) : null;
  const mirrorTop = mirrorRect ? mirrorRect.y + mirrorRect.h + 10 : null;
  const uiZoom = useUiZoom();
  // polish:B the podium shot comes first: the table waits for it, and the HUD gives it the screen
  const podiumStage = props.raceEnd?.podium.stage;
  // … then, after an offline AI race, the full-screen podium
  const podiumUp = podiumStage === "playing" || podiumStage === "board";
  // The pre-race show has the whole screen while it plays
  const showUp = props.preRaceShow?.ui.stage === "playing";
  // The layout editor: the HUD stays on screen but takes no input, and draws the editor's copy of the layout's parts
  // until Done saves it
  const editMode = Boolean(props.hudEditor);
  const hudRootRef = useRef<HTMLDivElement | null>(null);
  const [draftParts, setDraftParts] = useState<HudLayoutParts | null>(null);
  // Kept per layout drawn: a phone's HUD (or the touch pads') has its own, apart from the layout it stands in for
  const partsKey = hudPartsKey(preset, phone);
  const savedParts = hud?.parts?.[partsKey];
  const layoutParts = editMode ? (draftParts ?? savedParts) : savedParts;
  setActiveHudParts(layoutParts, editMode);
  // The touch controls' placements (touch-parts.ts): the editor's copy while it is open, as saved otherwise
  const [draftTouchParts, setDraftTouchParts] = useState<TouchParts | null>(null);
  const savedTouchParts = props.touchControls?.parts;
  const touchParts = editMode ? (draftTouchParts ?? savedTouchParts) : savedTouchParts;
  // Paused or in a replay, the HUD stays mounted (folds, lap history and timers carry on) but hides and takes no input;
  // the results card owns the D-pad and keys while it is up
  const baseHidden = editMode || paused || Boolean(props.seatPanel) || Boolean(props.replay) || podiumUp || showUp;
  const hudModeRef = useRef<HudMode>(baseHidden ? "hidden" : "live");
  // The HUD pad button (R3 by default) clears every panel off the screen; start lights and alerts stay
  const [hudHidden, setHudHidden] = useState(false);
  // The editor opens on the HUD with every panel up, from the layout as saved
  useEffect(() => {
    if (editMode) setHudHidden(false);
    else {
      setDraftParts(null);
      setDraftTouchParts(null);
    }
  }, [editMode]);
  const [hiddenNote, setHiddenNote] = useState(false);
  useEffect(() => {
    const toggle = () => {
      if (hudModeRef.current !== "hidden") setHudHidden((h) => !h);
    };
    window.addEventListener(HUD_TOGGLE_EVENT.hud, toggle);
    return () => window.removeEventListener(HUD_TOGGLE_EVENT.hud, toggle);
  }, []);
  // The ACC-Like layout's list key (bindings.ts `gtSimList`): its list between the relative and the standings, saved as
  // the layout's settings card's choice, so the key and the card stay in step and the choice lasts
  const onChangeSettings = props.displayPanel?.onChangeSettings;
  const listKeyLive = !phone && preset === "gt-sim";
  useEffect(() => {
    if (!listKeyLive || !onChangeSettings) return;
    const flip = () => onChangeSettings((st) => ({ ...st, hud: { ...st.hud, gtSim: switchGtSimList(st.hud.gtSim) } }));
    window.addEventListener(HUD_TOGGLE_EVENT.gtSimList, flip);
    return () => window.removeEventListener(HUD_TOGGLE_EVENT.gtSimList, flip);
  }, [listKeyLive, onChangeSettings]);
  useEffect(() => {
    setHiddenNote(hudHidden);
    if (!hudHidden) return;
    const id = window.setTimeout(() => setHiddenNote(false), 2500);
    return () => window.clearTimeout(id);
  }, [hudHidden]);

  const handleCloseResults = useCallback(() => props.onCloseResults?.(), [props.onCloseResults]);
  const style = phone ? PHONE_STYLE : HUD_STYLES[preset];
  const gtLike = hud?.gtLike ?? DEFAULT_GT_LIKE_SETTINGS;
  // GT-Like's blind-spot arcs take the shared radar's place; with them off the radar comes back, except while the MFD's
  // Radar sheet is on screen (no radar twice)
  const [mfdRadarShown, setMfdRadarShown] = useState(false);
  const ownRadar = !phone && preset === "touring" ? gtLike.blindSpot || mfdRadarShown : Boolean(style?.ownRadar);
  // GT-Like's own start lights: its countdown ring, drawn in the shared gantry's place
  const gtRing = !phone && preset === "touring" && gtLike.countdown;
  // A layout that shows race control's calls or the pit stop itself (now, with the player's switches): the shared
  // notices step aside for those
  const ownCalls = ownsNotices(style?.ownRaceControl, hud);
  const styleOwnPit = ownsNotices(style?.ownPit, hud);
  const thirdPartySkin = thirdPartySkinOf(preset, phone);
  const isThirdParty = thirdPartySkin !== null;
  // The force-feedback strength the car drives with (its own, else the wheel's), while a wheel's force feedback is live
  const wheelSettings = props.displayPanel?.settings.wheel;
  const ffbGain = props.ffbMeter && wheelSettings ? (wheelSettings.ffbPerCar?.[props.vehicleModel]?.gain ?? wheelSettings.ffbGain) : null;
  const weatherNode = props.weather && !phone ? <WeatherBadge weather={props.weather} variant="panel" /> : null;
  const trackInfo = getTrackInfo(ACTIVE_TRACK_ID);
  // The lap board: large screens only (never with the touch pads or the phone layout), outside races, where the race's
  // own tower and split gaps sit. Built in the shell so 30 Hz telemetry ticks never re-render it.
  const boardKeyName = props.keyNames?.board;
  const boardNode =
    props.onChangeBoardWidget && largeScreen && !phone ? (
      <div>
        <BoardWidget
          trackId={ACTIVE_TRACK_ID}
          trackName={trackInfo.name}
          vehicle={props.vehicleModel}
          driverName={props.displayPanel?.settings.profile.name ?? ""}
          realism={props.conditionsPanel?.realism ?? props.displayPanel?.settings.realism ?? "full"}
          mode={hud?.boardWidget ?? "lapEnd"}
          onChangeMode={props.onChangeBoardWidget}
          keyName={boardKeyName && boardKeyName !== "—" ? boardKeyName : undefined}
        />
      </div>
    ) : null;
  // polish:A — the time trial's target sits where a race's split gaps would, the lap board under it
  const trial = props.trialPanel ?? null;
  const targetNode =
    (props.challengeTarget || trial) && !phone ? (
      <ChallengeTargetPanel
        target={props.challengeTarget ?? null}
        upload={trial?.upload}
        onPostAgain={trial?.onPostAgain}
        onFlyingLap={trial?.onFlyingLap}
        flyingLapKey={trial?.flyingLapKey}
        permanent={trial?.permanent}
      />
    ) : null;

  const showChannels = !phone && hud?.engineeringTelemetry === true;
  const channelsNode = showChannels ? <ChannelsSlot /> : null;
  const showKeyHints = !phone && !style?.ownsBottomLeft;
  // Telemetry (and the styles with a trace of their own) have their own; a phone's thumbs sit where the trace would
  const showTrace = !phone && !style?.ownTrace && hud?.inputTrace === true;
  const scale = (hud?.scale ?? 1) * uiZoom;
  // Touch screens have no Esc key: a Menu button opens the pause menu
  const menuButton = (
    <span className="pointer-events-auto hidden pointer-coarse:block">
      {isThirdParty ? (
        <SkinButton
          onClick={props.onTogglePause}
          onPointerEnter={keepFocusOffHover}
          className="h-9 gap-2 px-3.5 text-[12px] font-bold uppercase"
        >
          <Icon name="menu" size="sm" />
          {words.menu}
        </SkinButton>
      ) : (
        <Button variant="secondary" size="md" icon={<Icon name="menu" />} onClick={props.onTogglePause} onPointerEnter={keepFocusOffHover}>
          {words.menu}
        </Button>
      )}
    </span>
  );
  const qualityNoticeNode = <QualityNotice notice={props.qualityNotice ?? null} />;
  const ffbNode = props.ffbMeter ? <FfbMeter {...props.ffbMeter} /> : null;
  // A layout whose corners are full starts the MFD as its status pill (its `mfdFolded`)
  // The lap summary toast lifts itself above anything marked data-hud-avoid
  const mfdNode = (
    <div data-hud-avoid>
      <MultiPageMfd
        telemetry={props.telemetry}
        source={telemetrySource ?? null}
        onChangeTuner={props.onChangeLiveTuner}
        tracker={lapTracker}
        trackLengthM={track.totalLengthM}
        compound={tireCompound}
        playerCode={props.profile?.code}
        onChangePitStrategy={props.onChangePitStrategy}
        radarSheet={preset === "touring" && gtLike.mfdRadar}
        onRadarShown={setMfdRadarShown}
        autoFold={hud?.mfdAutoCollapse ?? false}
        defaultFolded={(hud?.mfdAutoCollapse ?? false) || Boolean(style?.mfdFolded)}
      />
    </div>
  );

  // Inert as well as invisible, except under the layout editor, which shows it
  // (watching, the spectator's HUD takes the driver's place)
  const hidden = (baseHidden && !editMode) || Boolean(props.watch);
  const resultsAllowed = !props.resultsClosed && podiumStage !== "waiting" && !podiumUp;

  return (
    <TelemetryProvider source={telemetrySource ?? null} fallback={props.telemetry}>
    <HudModeProvider baseHidden={baseHidden} resultsAllowed={resultsAllowed} hudModeRef={hudModeRef}>
    <HudSkinProvider skin={thirdPartySkin}>
    <HudRunProvider t={props.telemetry} source={telemetrySource ?? null} sessionSeq={props.sessionSeq}>
    <HotHudProvider value={hotLayer}>
    <OffTrackGlowSync hidden={hidden} onOffTrackGlow={props.onOffTrackGlow} />
    {/* The corner groups keep clear of a notch and the home indicator, and past 2.4:1 (a 32:9 screen) they keep to
        a centred frame instead of the far edges. What belongs to the whole window is fixed to it instead. */}
    <div
      ref={hudRootRef}
      data-hud-root=""
      inert={baseHidden || Boolean(props.watch)}
      dir="ltr"
      className={`lc-safe-frame pointer-events-none fixed z-20 mx-auto max-w-[calc(100vh*2.4)] supports-[height:100dvh]:max-w-[calc(100dvh*2.4)] select-none p-3 sm:p-4 ${hidden ? "invisible" : ""} ${skinRootClass(thirdPartySkin) ?? ""}`}
    >
      {/* Proximity radar: centred just under the horizon, invisible until a car is within 25 m (shown with a sample blip in HUD edit mode) */}
      {(hud?.radar !== false || editMode) && !ownRadar && !hudHidden && !phone ? (
        <ProximityRadarSlot editMode={editMode} />
      ) : null}
      {/* A full-screen style (every layout: the game's own and the third-party ones): one layer. The run's laps, fuel
          use and clock live above it, so hiding the HUD or switching layout keeps them */}
      {hudHidden ? null : (
        <ActiveStyleSlot
          hotHud={hotHud}
          hotLayer={hotLayer}
          lapTracker={lapTracker}
          layoutParts={layoutParts}
          editMode={editMode}
          style={style}
          hudMap={hudMap}
          tireCompound={tireCompound}
          scale={scale}
          trackInfo={trackInfo}
          phone={phone}
          touch={touch}
          isThirdParty={isThirdParty}
          mirrorTop={mirrorTop}
          hud={hud}
          cameraMode={cameraMode}
          carId={props.carId}
          peerStats={props.peerStats}
          ffbGain={ffbGain}
          limiterKey={props.keyNames?.pitLimiter}
          weather={props.weather}
          ffbNode={ffbNode}
          mfdNode={mfdNode}
          channelsNode={channelsNode}
          weatherNode={weatherNode}
          boardNode={boardNode}
          targetNode={targetNode}
        />
      )}

      {/* The race's broadcast: driver cards and the battle strip, in an offline AI race (a career round's named by its
          context); kept mounted through a pause so it loses nothing, shown on the live HUD only. Not on a phone's
          screen or under the touch controls, where its corner is the controls' */}
      {hud?.raceEventCards !== false && !phone && !touch ? (
        <RaceBroadcastSlot
          context={props.preRaceShow?.ui.context ?? null}
          hudHidden={hudHidden}
          scale={scale}
          layout={preset}
        />
      ) : null}

      {/* A frame round the virtual mirror, so its sky never reads as the real one (the renderer places it in window pixels) */}
      {mirrorRect && !hudHidden ? (
        <div
          aria-hidden
          className={`fixed shadow-[0_0_0_3px_var(--color-lc-void),0_0_0_4px_rgb(255_255_255/0.14),0_14px_40px_rgb(0_0_0/0.5)] ${
            isThirdParty && thirdPartySkin !== "irdashies" ? "rounded-none" : "rounded-md"
          }`}
          style={{ left: mirrorRect.x, top: mirrorRect.y, width: mirrorRect.w, height: mirrorRect.h }}
        />
      ) : null}
      {/* Top-centre: start lights and race-control notifications (under the Phone HUD's gear and speed). As wide as its
          widest notice up to the screen's width less a margin: placed at left 50 % it would otherwise get only half
          the screen, and in portrait the notices wrapped to three lines and spilled out of their pills */}
      {/* data-touch-ignore: the touch controls keep clear of a notice line here by rule (touch-layout.ts), not of each
          notice as it comes and goes */}
      <TopCenterAlerts
        hotHud={hotHud}
        hotLayer={hotLayer}
        lapTracker={lapTracker}
        layoutParts={layoutParts}
        editMode={editMode}
        phone={phone}
        preset={preset}
        style={style}
        thirdPartySkin={thirdPartySkin}
        isThirdParty={isThirdParty}
        hud={hud}
        gtLike={gtLike}
        gtRing={gtRing}
        ownCalls={ownCalls}
        styleOwnPit={styleOwnPit}
        mirrorTop={mirrorTop}
        scale={scale}
        hudHidden={hudHidden}
        tireCompound={tireCompound}
        tyreCompounds={props.tyreCompounds}
        weatherWaterMm={props.weather?.waterMm}
        limiterKey={props.keyNames?.pitLimiter}
        showLaunchHint={showLaunchHint}
        launchHintText={launchHintText}
        wheelUncalibrated={Boolean(props.wheelUncalibrated)}
        onOpenControls={props.onOpenControls}
        mouseSteerEnabled={mouseSteerEnabled}
        mousePedalsEnabled={mousePedalsEnabled}
        mousePedalsWaiting={mousePedalsWaiting}
        mouseSteerLabel={mouseSteerLabel}
        words={words}
        menuButton={style && !touch ? menuButton : null}
        qualityNotice={qualityNoticeNode}
        gridRulesBanner={props.gridRulesBanner ?? null}
        careerChip={props.careerChip ?? null}
      />

      {/* A manual start's checklist on the right edge, between the right-hand corners, as the F1 games place it: the
          centre stays the lights' own */}
      <LaunchCueSlot scale={scale} hudHidden={hudHidden} />

      {hudHidden ? null : (
      <>
      {/* Fallback top-right: on touch screens (no Esc key) a button for the pause menu */}
      {!style ? (
        <div className="pointer-events-auto absolute top-3 end-3 flex flex-col items-end gap-2 sm:top-4 sm:end-4" style={anchor(scale, "top right")}>
          {menuButton}
        </div>
      ) : null}

      {/* Bottom-left: LibreCorsa badge and key hints */}
      {/* data-hud-floor: the lap board above this corner keeps clear of it */}
      <KeyHintsSlot
        scale={scale}
        showKeyHints={showKeyHints}
        hasStyle={Boolean(style)}
        inputMode={inputMode}
        padFamily={padFamily}
        keyNames={props.keyNames}
        hasBoardWidget={Boolean(boardNode)}
        boardKeyName={boardKeyName}
        weather={props.weather}
        words={words}
      />

      {/* Fallback bottom-right: Live Tuner MFD, engineering channels (when active) */}
      {/* Only without a full-screen style: a style draws its own MFD, and a second (hidden) one would still take the D-pad */}
      {!style ? (
      <div className="absolute end-3 bottom-3 flex flex-col items-end gap-2 sm:end-4 sm:bottom-4" style={anchor(scale, "bottom right")}>
        <div className="hidden sm:block">
          {mfdNode}
        </div>
        {channelsNode}
      </div>
      ) : null}

      {/* Bottom-centre: the optional input trace (above the style's strip or dash) */}
      <InputTraceSlot style={style} scale={scale} showTrace={showTrace} />
      </>
      )}

      {hiddenNote ? (
        isThirdParty ? (
          <SkinBanner
            role="status"
            cut="sm"
            className="absolute bottom-6 left-1/2 inline-flex h-9 -translate-x-1/2 items-center px-4 text-[13px] font-semibold"
          >
            {props.hudToggleButton ? th("offKey", { key: props.hudToggleButton }) : th("off")}
          </SkinBanner>
        ) : (
          <div
            role="status"
            className={`absolute bottom-6 left-1/2 inline-flex h-9 -translate-x-1/2 items-center rounded-lc-row px-4 lc-title text-[13px] text-lc-chalk ${HUD_GLASS}`}
          >
            {props.hudToggleButton ? th("offKey", { key: props.hudToggleButton }) : th("off")}
          </div>
        )
      ) : null}

      {/* Portalled to the page: places itself bottom right over the MFD and dash, top centre on touch */}
      {props.lapSummary ? <LapSummary {...props.lapSummary} /> : null}

      {/* Settings > Display > HUD: the frame rate, top right */}
      {hud?.showFps ? <FpsCounter /> : null}

      {props.touchControls ? (
        <TouchControlsSlot
          touchControls={props.touchControls}
          hudLayout={preset}
          hudScale={scale}
          phoneHud={phone}
          parts={touchParts}
          editing={editMode}
        />
      ) : null}

      {/* Mounted only while it can take input: under the pause menu or a replay it would be a second focus owner */}
      {resultsAllowed && !hidden ? (
        <RaceResultsSlot
          pageDir={pageDir}
          trackName={trackInfo.name}
          onClose={handleCloseResults}
          onRestart={props.onRestartRace}
          onWatchReplay={props.onWatchReplay}
          onBackToLobby={props.onBackToLobby}
          backLabel={props.backToLobbyLabel}
          raceEnd={props.raceEnd}
        />
      ) : null}
    </div>

    {showUp && !paused && props.preRaceShow ? (
      <PreRaceShow
        ui={props.preRaceShow.ui}
        timeS={props.preRaceShow.timeS}
        onNext={props.preRaceShow.onNext}
        onSkip={props.preRaceShow.onSkip}
        onStart={props.preRaceShow.onStart}
        weather={props.weather}
        compound={tireCompound}
        compounds={props.tyreCompounds}
        trackInfo={trackInfo}
      />
    ) : null}
    {podiumStage === "playing" && !paused && props.raceEnd ? (
      <PodiumOverlay rows={props.raceEnd.podium.rows} trackName={trackInfo.name} onSkip={props.watch?.broadcast ? undefined : props.raceEnd.onSkipPodium} />
    ) : null}
    {podiumStage === "board" && !paused && props.raceEnd ? (
      <PodiumBoardSlot
        raceEnd={props.raceEnd}
        trackName={trackInfo.name}
        watchBroadcast={Boolean(props.watch?.broadcast)}
      />
    ) : null}

    <CameraToast
      cameraMode={cameraMode}
      active={!paused && !props.seatPanel && !podiumUp && !showUp}
      freeCameraKey={props.keyNames?.freeCamera}
    />
    <DriveModeToastSlot
      active={!paused && !props.seatPanel && !podiumUp && !showUp && !props.replay}
    />

    {/* (not over the podium, which names the cars itself) */}
    {props.watch && !paused && !props.replay && !podiumUp ? (
      <WatchHudSlot pageDir={pageDir} watch={props.watch} />
    ) : null}

    {/* Instant replay: only the badge and the transport bar show (under the pause menu, neither) */}
    {props.replay && !paused ? (
      <div dir="ltr" className="lc-safe-frame pointer-events-none fixed z-20 select-none">
        <div
          role="status"
          className={`lc-ui-zoom absolute top-13 left-1/2 inline-flex h-9.5 -translate-x-1/2 items-center gap-2.5 rounded-full pe-4.5 ps-3.5 text-lc-chalk sm:top-17 short:top-2 short:h-7 short:gap-1.5 short:px-3 ${HUD_GLASS}`}
        >
          <Icon name="replay" size="sm" className="short:size-3.5" />
          <span className="lc-disp text-[18px] short:text-[13px]">{words.replay}</span>
        </div>
        {props.replay.hudShown && props.replayView ? <ReplayHudFor view={props.replayView} cars={props.replay.cars} /> : null}
        <div className="pointer-events-auto">
          <ReplayBar {...props.replay} freeCameraKeyLabel={props.keyNames?.freeCamera} />
        </div>
      </div>
    ) : null}

    {editMode ? (
      <HudEditor
        parts={layoutParts ?? {}}
        hudRootRef={hudRootRef}
        onChange={setDraftParts}
        touch={props.touchControls ? { parts: touchParts ?? NO_TOUCH_PARTS, onChange: setDraftTouchParts } : null}
        onDone={() => {
          const next = draftParts;
          const nextTouch = draftTouchParts;
          if (next || nextTouch) {
            props.displayPanel?.onChangeSettings((st) => ({
              ...st,
              hud: next ? { ...st.hud, parts: withLayoutParts(st.hud.parts, partsKey, next) } : st.hud,
              touch: nextTouch ? { ...st.touch, parts: nextTouch } : st.touch,
            }));
          }
          props.hudEditor?.onClose();
        }}
        onCancel={() => props.hudEditor?.onClose()}
      />
    ) : null}

    {/* In a headset the pause menu is the headset's HUD panel: this one would take the pad's presses unseen */}
    {paused && !editMode && !props.displayPanel?.vrActive ? (
      <PauseMenu
        {...props}
        mouseSteerEnabled={mouseSteerEnabled}
        gamepadAssist={gamepadAssist}
        initialRoomCode={inviteRoom ?? ""}
        openMultiplayer={!inviteUsed && Boolean(inviteRoom) && (props.p2pStatus?.connectedWebRtcPeers ?? 0) === 0}
        onCycleCamera={onCycleCamera}
        covered={props.pauseMenuCovered}
        onCalibrateTilt={props.touchControls?.tiltSteer ? props.touchControls.onCalibrateTilt : undefined}
        touchInput={Boolean(props.touchControls)}
      />
    ) : null}
    </HotHudProvider>
    </HudRunProvider>
    </HudSkinProvider>
    </HudModeProvider>
    </TelemetryProvider>
  );
};
