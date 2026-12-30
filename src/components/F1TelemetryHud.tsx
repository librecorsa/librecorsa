"use client";

import { ersButtons } from "./hud/ers-buttons";
import { connectedPads, isLikelyWheel } from "@/lib/input/device-input";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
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
import { type BuiltTrackData, getActivePointToPoint } from "@/lib/track-data";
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
import { MuteToast } from "./hud/MuteToast";
import { F12026ChannelsPanel } from "./hud/F12026ChannelsPanel";
import { MultiPageMfd } from "./hud/MultiPageMfd";
import { useLapDeltaTracker } from "./hud/useLapDelta";
import { HUD_BRAKE, HUD_GLASS, HUD_INFO, HUD_LBL, HUD_THROTTLE, HUD_YELLOW, aidsActive, raceState } from "./hud/hud-format";
import { Button } from "./ui/Button";
import { Icon } from "./ui/icons/Icon";
import { KeyCap, PadGlyph } from "./ui/prompts";
import { HudModeContext, type HudMode } from "./hud/hud-mode";
import { drivingHudOff } from "@/lib/show/results-backdrop";
import { type AeroNotice, aeroNotice, aeroReadout, carHasDrs, latestAeroEvent } from "./hud/aero-label";
import { LibreCorsaLogo } from "./ui/LibreCorsaLogo";
import { InputTrace } from "./hud/InputTrace";
import { PedalBars, pedalLayers } from "./hud/PedalBars";
import { ProximityRadar } from "./hud/ProximityRadar";
import { virtualMirrorRect } from "@/lib/render/virtual-mirror";
import { DeltaBar } from "./hud/DeltaBar";
import { SplitGaps, splitShape } from "./hud/SplitGaps";
import { WeatherBadge, type WeatherHudState } from "./hud/WeatherBadge";
import { FfbMeter } from "./hud/FfbMeter";
import { LapSummary } from "./hud/LapSummary";
import { PerfOverlay } from "./hud/PerfOverlay";
import { RaceResults } from "./hud/RaceResults";
import { RaceNotice } from "./hud/RaceNotice";
import { RaceControlBanner } from "./hud/RaceControlBanner";
import { RaceFlagBanner } from "./hud/RaceFlagBanner";
import { RaceFuelNote } from "./hud/RaceFuelNote";
import { directorFlagBanner } from "@/lib/net/steward/race-flags";
import { WatchHud, type WatchHudProps } from "./hud/WatchHud";
import { FinalLapNotice } from "./hud/FinalLapNotice";
import { PitStopOverlay } from "./hud/PitStopOverlay";
import { TyreCallChip } from "./hud/TyreCallChip";
import { QualityNotice } from "./hud/QualityNotice";
import { RaceIncidentFeed } from "./hud/RaceIncidentFeed";
import { noticesCompact, OffTrackNoteHold } from "./hud/race-messages";
import { WrongWayNotice } from "./hud/WrongWayNotice";
import { RecoveryPrompt } from "./hud/RecoveryPrompt";
import { FreeRoamQuickMenu } from "./hud/FreeRoamQuickMenu";
import { StreetEventsHud } from "./hud/StreetEventsHud";
import { LowFuelNotice } from "./hud/LowFuelNotice";
import { InputOffNotice } from "./hud/InputOffNotice";
import { LeadInCountdown } from "./hud/LeadInCountdown";
import { TOUCH_MENU_ROOM, TouchMenuButton, touchMenuMayFade, useCoarsePointer } from "./hud/TouchMenuButton";
import { inputOffNotice } from "@/lib/input/input-off-notice";
import { DamageWidget } from "./hud/DamageWidget";
import { carClassCode } from "./hud/styles/game-style-parts";
import { DamageAlert, useDamageAlert } from "./hud/DamageAlert";
import { ReplayLayer, type ReplayLayerProps } from "./hud/ReplayLayer";
import type { ReplayCarView } from "@/lib/sim/replay-view";
import { TouchControls, type TouchCarState, type TouchControlsProps } from "./hud/TouchControls";
import { TouchMfdSheet, useTouchMfd } from "./hud/TouchMfd";
import { touchMfdOffered } from "@/lib/input/touch-mfd";
import { getTrackInfo } from "@/lib/track-registry";
import { useInputMode } from "./menu/input-mode";
import { ACTIVE_TRACK_ID } from "@/lib/track-data";
import { onFreeRoamMap } from "@/lib/free-roam";
import { BladeHud, BLADE_STYLE } from "./hud/styles/BladeHud";
import { TracksideHud, TRACKSIDE_STYLE } from "./hud/styles/TracksideHud";
import { PitWallHud, PIT_WALL_STYLE } from "./hud/styles/PitWallHud";
import { EnduranceHud, ENDURANCE_STYLE } from "./hud/styles/EnduranceHud";
import { RacingLineHud, RACING_LINE_STYLE } from "./hud/styles/RacingLineHud";
import { MinimalHud, MINIMAL_STYLE } from "./hud/styles/MinimalHud";
import { PhoneHud, usePhoneHudLayout, usePhoneLayout } from "./hud/styles/PhoneHud";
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
import { SIM_TELEMETRY_STYLE, SimTelemetryHud } from "./hud/styles/SimTelemetryHud";
import { switchGtSimList } from "@/lib/settings/gt-sim-hud";
import { HudRunProvider } from "./hud/styles/third-party-parts";
import {
  HudSkinProvider,
  SkinBanner,
  SkinButton,
  SkinPanel,
  type SkinTone,
  skinCss,
  skinRootClass,
  thirdPartySkinOf,
} from "./hud/styles/third-party-skin";
import { useUiZoom } from "@/lib/ui-zoom";
import { EDGE, useBladeFit } from "./hud/styles/BladeParts";
import { anchor, buildHudMap, revRangeOf, setActiveHudParts, useLapInvalid, type HudDesignProps, type HudStyleOptions } from "./hud/styles/hud-style-parts";
import { hudPartsKey, withLayoutParts, type HudLayoutParts } from "@/lib/settings/hud-parts";
import type { TouchParts } from "@/lib/settings/touch-parts";
import type { BoardWidgetMode, HudPreset } from "@/lib/settings/player-settings";
import { DEFAULT_HUD_PRESET, ownsNotices, PHONE_HUD_ATTR, showsPhoneHud } from "@/lib/settings/hud-layouts";
import { BoardWidget, useLargeScreen } from "./hud/BoardWidget";
import { HotLapPanel, type HotLapProps } from "./hud/HotLapPanel";
import { SoloSessionContext } from "./hud/solo-session";
import type { SoloSession } from "@/lib/session-name";
import { PodiumOverlay } from "./hud/PodiumOverlay";
import { PodiumBoard } from "./hud/PodiumBoard";
import type { RaceSeriesId } from "@/lib/net/race-series";
import type { NextRaceProps } from "./hud/RaceResults";
import type { SupportCardOffer } from "@/components/support/SupportCard";
import type { PodiumUi } from "@/lib/render/podium-shot";
import type { PreRaceShowUi } from "@/lib/render/pre-race-show";
import { PreRaceShow } from "./hud/pre-race/PreRaceShow";
import { RaceBroadcast } from "./hud/RaceBroadcast";
import { playerDriving } from "@/lib/broadcast/battle";
import type { RaceRecord } from "@/lib/sim/race-history";
import { uiViewportWidth } from "@/lib/display/ui-frame";
import { HotHudProvider, HudReading, LIVE_KEYS, LiveSlot, useHotHud, type HotKeys } from "./hud/hot-hud";
import type { SabHudRuntime } from "./hud/sab-hud-source";
import { createHudStructGate, hotHudLayout } from "./hud/hud-struct";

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
  h2h: { component: HeadToHeadHud, bottomClearance: 216, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownRadar: true },
  retro: { component: RetroHud, bottomClearance: 292, ownsBottomLeft: true, mfdFolded: true, topClearance: 120, ownDeltaBar: true, ownRadar: true, ownDamage: true },
  blocks: { component: BlocksHud, bottomClearance: 200, ownsBottomLeft: true, mfdFolded: true, topClearance: 124, ownDeltaBar: true, ownRadar: true },
  "grand-prix": { component: GrandPrixHud, bottomClearance: 120, ownsBottomLeft: true, ownTrace: true, mfdFolded: true, ownDeltaBar: true, ownRadar: true },
  // The game's own layouts after a road-racing game's and a Formula game's race screens
  touring: { component: GtLikeHud, ...GT_LIKE_STYLE },
  formula: { component: F1LikeHud, bottomClearance: 160, ownsBottomLeft: true, mfdFolded: true, ownDeltaBar: true, ownDamage: true },
  // ACC-Like: the game's own layout after a GT3 sim's race screen
  "gt-sim": { component: GtSimHud, ...GT_SIM_STYLE },
  // Telemetry: the physics' readings on the edges, for watching it work (sim-telemetry-painter.ts)
  "sim-telemetry": { component: SimTelemetryHud, ...SIM_TELEMETRY_STYLE },
};
/** Every preset gives way to the Phone HUD on a phone-sized screen, and the game's own wherever the touch controls are up (`showsPhoneHud`) */
const PHONE_STYLE: HudStyleDef = { component: PhoneHud, bottomClearance: 16 };

const noTelemetrySubscribe = () => () => {};
const noPodiumTime = () => 0;
/** No touch controls placed yet: one object, so the editor's props hold still */
const NO_TOUCH_PARTS: TouchParts = {};

export interface TelemetrySource {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => CarTelemetry;
  /** Moves when a snapshot updated in place should be read again (`HotTelemetrySource.version`) */
  version?: () => number;
  /** ... and its newest reading as an object of its own, which React renders from (`HotTelemetrySource.commit`) */
  commit?: () => CarTelemetry;
}

interface F1TelemetryHudProps extends MultiplayerPanelProps {
  /** What the Settings screen's rows read and change: the pause menu's Quick settings tab draws the same rows */
  settingsEnv?: SettingsEnv;
  track: BuiltTrackData;
  telemetry: CarTelemetry;
  /** Live high-frequency telemetry store; when provided, the HUD subscribes directly without re-rendering its parent */
  telemetrySource?: TelemetrySource;
  /**
   * The V4 sim's HUD runtime (sab-hud-source.ts), reading the shared buffer: when given it is the telemetry store (in
   * place of `telemetrySource`), and the Telemetry layout reads the frame's own readings from it
   */
  sabHud?: SabHudRuntime | null;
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
  /** The qualifying (min) the pause menu's Start race drives first; 0: the race starts at once */
  qualifyingFirst?: number;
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
  /**
   * The race results are up over the drive (also under the pause menu opened over them): the session fades the
   * drive's sound and films the car from outside behind them (show/results-backdrop.ts)
   */
  onResultsShown?: (on: boolean) => void;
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
  /** The drive is held for something else (the guided lap's result): no pause menu */
  pauseMenuOff?: boolean;
  onTogglePause: () => void;
  onOpenControls?: () => void;
  /** Opens Settings over the pause menu on a category (the pause menu's links from Conditions and the Garage) */
  onOpenSettings?: (category?: SettingsCategory, tab?: string) => void;
  /** Settings from free roam's quick menu: the drive goes on when it closes */
  onOpenSettingsFromDrive?: () => void;
  /** New lights are being compiled: the drive is paused for a moment behind a cover */
  preparingLights?: boolean;
  /** Weather, time of day and the track's grip, for the pause menu's Conditions tab */
  conditionsPanel?: ConditionsPanelProps;
  onExitToTitle?: () => void;
  /** The music playing, and the pause menu's skip */
  nowPlaying?: NowPlaying | null;
  onSkipTrack?: () => void;
  keyNames?: Partial<Record<"camera" | "freeCamera" | "tvCamera" | "racingLine" | "mute" | "mouseSteer" | "autopilot" | "restart" | "shiftUp" | "shiftDown" | "board" | "headlights" | "pitLimiter", string>>;
  /** The free camera's button on the controller and on the wheel, as printed (null: none bound), for the notice while it is on */
  freeCameraButtons?: Partial<Record<"controller" | "wheel", string | null>>;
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
  /** The guided first lap's instruction (tutorial/GuidedLapCard.tsx), over the other notices */
  guidedLap?: React.ReactNode;
  onSkipGuidedLap?: () => void;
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
  saveReplay?: React.ComponentProps<typeof RaceResults>["saveReplay"];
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
    /** Race A, B or C: its finishers take championship points */
    series?: RaceSeriesId;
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
  replay?: ReplayLayerProps | null;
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
  /** What this drive is outside a race, for the session's name; absent: a hot lap (free roam, on its maps) */
  soloSession?: SoloSession;
  /** A hot lap's target; null or absent: none (a race, a room, the time trial and so on, or switched off) */
  hotLap?: HotLapProps | null;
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
    hasAero: carHasDrs(t),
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

/**
 * LibreCorsa In-Race Telemetry HUD: timing tower & lap delta top-left, start gantry and race control
 * alerts top-centre, GPS circuit map top-right, 4-corner tyre matrix bottom-left, MoTeC speed cluster bottom-right.
 */
export const F1TelemetryHud: React.FC<F1TelemetryHudProps> = (props) => {
  const {
    track,
    telemetrySource: telemetrySourceProp,
    tireCompound,
    cameraMode,
    boostLatch,
    showLaunchHint = false,
    launchHintText: launchHintProp,
    mouseSteerEnabled = false,
    mousePedalsEnabled = false,
    mousePedalsWaiting = false,
    gamepadAssist = true,
    paused,
    onCycleCamera,
  } = props;
  // The V4 runtime, when there is one, is the store every live reading below subscribes to
  const telemetrySource: TelemetrySource | undefined = props.sabHud ?? telemetrySourceProp;
  const tx = useTranslations("game");
  const th = useTranslations("hud.hiddenNote");
  // The race HUD keeps its layout in every language; panels that read like a page (results) follow the language
  const pageDir = useI18nState().dir;
  // Read once per language: the HUD renders at the telemetry's rate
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
   * telemetry's rate, so this layer renders only when something it actually lays out moves (hud-struct.ts) and the
   * panels that still want React watch their own readings below. Every other layout reads the telemetry as it always
   * did, and renders with it.
   */
  const hotHud = hotHudLayout(preset, phone) && Boolean(telemetrySource);
  /**
   * Telemetry draws its readings on its own canvas a display frame (SimTelemetryHud): like a hot layout, this layer
   * renders for it only when something it lays out moves, and its panels that still want React watch their own
   */
  const structGated = hotHud || (preset === "sim-telemetry" && !phone && Boolean(telemetrySource));

  const fallbackTelemetry = useCallback(() => props.telemetry, [props.telemetry]);
  // V4's store updates one object in place: React renders from its commits, a new object each (`commit`)
  const liveSnapshot = telemetrySource?.commit ?? telemetrySource?.getSnapshot ?? fallbackTelemetry;
  const gate = useRef<{ from: () => CarTelemetry; read: () => CarTelemetry } | null>(null);
  if (gate.current === null || gate.current.from !== liveSnapshot)
    gate.current = { from: liveSnapshot, read: createHudStructGate(telemetrySource?.getSnapshot ?? fallbackTelemetry, telemetrySource?.version, telemetrySource?.commit) };
  const liveTelemetry = useSyncExternalStore(
    telemetrySource?.subscribe ?? noTelemetrySubscribe,
    structGated ? gate.current.read : liveSnapshot,
    fallbackTelemetry
  );
  const telemetry = telemetrySource ? liveTelemetry : props.telemetry;
  /** The store the panels that still render watch for themselves; null for a layout this layer renders for */
  const liveSource = structGated ? telemetrySource : null;
  const live = (keys: HotKeys, render: (t: CarTelemetry) => React.ReactNode) => (
    <LiveSlot source={liveSource} fallback={telemetry} keys={keys}>
      {render}
    </LiveSlot>
  );
  /**
   * "Calibrate pedals" only while a wheel is what drives: the setting can say Wheel while the car is driven on a pad or
   * the keyboard (the input in use is picked live), and before the car first moves only when a wheel is plugged in
   */
  const pedalsNotice =
    Boolean(props.wheelUncalibrated) &&
    !telemetry.race &&
    (telemetry.drivingInput === "wheel" || (telemetry.drivingInput === undefined && connectedPads().some(isLikelyWheel)));

  const inviteRoom = props.inviteRoom ?? null;
  // An invite link opens the multiplayer panel on the first pause only
  const [inviteUsed, setInviteUsed] = useState(false);
  useEffect(() => {
    if (paused) setInviteUsed(true);
  }, [paused]);
  const { mode: inputMode, family: padFamily } = useInputMode();
  const { tracker: lapTracker, deltaS: renderedDeltaS } = useLapDeltaTracker(telemetry, track.totalLengthM);
  // The writer keeps the delta and the lap's verdict moving between renders; without one they come from the render
  const hotLayer = useHotHud(telemetrySource, hotHud, lapTracker, telemetry);
  const mouseSample = () => hotLayer?.ctx.t ?? telemetry;
  const mousePedal = () => mouseSample().throttle - mouseSample().brake;
  const deltaS = hotLayer ? hotLayer.ctx.deltaS : renderedDeltaS;
  const race = telemetry.race;
  const f12026 = telemetry.f12026;
  const aeroNoticeNow = useAeroNotice(telemetry);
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
  const renderedLapInvalid = useLapInvalid(telemetry);
  // (a free-roam map has no lap to cut, no track limits and no lap to compare with)
  const freeRoam = onFreeRoamMap();
  const lapInvalid = !freeRoam && (hotLayer ? hotLayer.ctx.lapInvalid : renderedLapInvalid);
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
  const showResults = raceState(race).classified && !props.resultsClosed && podiumStage !== "waiting" && !podiumUp;
  // The layout editor: the HUD stays on screen but takes no input, and draws the editor's copy of the layout's parts
  // until Done saves it
  const editMode = Boolean(props.hudEditor);
  const hudRootRef = useRef<HTMLDivElement | null>(null);
  /** The off-track note held a moment after the car is back, so a wheel over the line and back can't flash it */
  const offTrackNote = useRef<OffTrackNoteHold | null>(null);
  if (offTrackNote.current === null) offTrackNote.current = new OffTrackNoteHold();
  // (an excursion under review says so at once: the hold only keeps the plain off-track note up)
  const offTrackHeld = (t: CarTelemetry) => {
    const held = offTrackNote.current!.at(Boolean(t.offTrack), performance.now(), t.runId);
    return Boolean(t.offTrack) || (held && !t.trackLimits?.pending);
  };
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
  const hudMode: HudMode = editMode || paused || props.seatPanel || props.replay || podiumUp || showUp ? "hidden" : showResults ? "results" : "live";
  const hudModeRef = useRef(hudMode);
  hudModeRef.current = hudMode;
  // The HUD pad button (R3 by default) clears every panel off the screen; start lights and alerts stay
  const [hudOff, setHudOff] = useState(false);
  // ... and the race results clear them too, as the podium does: the results are read over the car's cool-down lap, not
  // over a speedometer (the results card itself is not one of these panels)
  const hudHidden = drivingHudOff(hudOff, hudMode);
  // The editor opens on the HUD with every panel up, from the layout as saved
  useEffect(() => {
    if (editMode) setHudOff(false);
    else {
      setDraftParts(null);
      setDraftTouchParts(null);
    }
  }, [editMode]);
  const [hiddenNote, setHiddenNote] = useState(false);
  useEffect(() => {
    const toggle = () => {
      // (not under the results either: the panels are off there whatever the switch says)
      if (hudModeRef.current === "live") setHudOff((h) => !h);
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
    setHiddenNote(hudOff);
    if (!hudOff) return;
    const id = window.setTimeout(() => setHiddenNote(false), 2500);
    return () => window.clearTimeout(id);
  }, [hudOff]);


  const lightsPhase = race?.phase === "lights";
  const rollingPhase = Boolean(race?.phase === "racing" && race.rollingFormation);
  const rawTouchCar = props.touchControls ? touchCarState(telemetry, lightsPhase) : null;
  const touchCar = useMemo<TouchCarState | null>(
    () => rawTouchCar,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      rawTouchCar?.hasErs,
      rawTouchCar?.hasAero,
      rawTouchCar?.aeroOpen,
      rawTouchCar?.aeroArmed,
      rawTouchCar?.boostOn,
      rawTouchCar?.boostLocked,
      rawTouchCar?.gear,
      rawTouchCar?.speedKmh,
      rawTouchCar?.runId,
      rawTouchCar?.lights,
    ]
  );
  const handleCloseResults = useCallback(() => props.onCloseResults?.(), [props.onCloseResults]);
  // One start message at a time (start-reminder.ts): the clock to a scheduled race's grid; on the grid before the
  // lights, the tip for the launch the start asks for, or the assisted start's throttle cue; under the lights, a manual
  // start's own checklist (LaunchCue), since the throttle with the clutch out there takes the car away early
  const startNotice = telemetry.startNotice;
  const startCue = startView(startNotice, { lightsPhase, launchCue: Boolean(telemetry.start) });
  const throttleCue = startCue.throttle;
  const style = phone ? PHONE_STYLE : HUD_STYLES[preset];
  const gtLike = hud?.gtLike ?? DEFAULT_GT_LIKE_SETTINGS;
  // The GT-Like layout's own pit-lane panel says what the shared pit notice would, so that one steps aside meanwhile
  const gtPitPanel = !phone && preset === "touring" && gtLike.pitPanel && pitPanelShown(telemetry);
  // GT-Like's blind-spot arcs take the shared radar's place; with them off the radar comes back, except while the MFD's
  // Radar sheet is on screen (no radar twice)
  const [mfdRadarShown, setMfdRadarShown] = useState(false);
  const ownRadar = !phone && preset === "touring" ? gtLike.blindSpot || mfdRadarShown : Boolean(style?.ownRadar);
  // GT-Like's own start lights: its countdown ring, drawn in the shared gantry's place
  const gtRing = !phone && preset === "touring" && gtLike.countdown;
  // A layout that shows race control's calls or the pit stop itself (now, with the player's switches): the shared
  // notices step aside for those
  const ownCalls = ownsNotices(style?.ownRaceControl, hud);
  // The player's say over the shared notices (Settings > Display > HUD): one slim line each, and which of them show
  const compactNotices = noticesCompact(hud, phone);
  const raceMessages = hud?.raceMessages ?? "all";
  // GT-Like's own pit-lane panel counts as the layout showing the pit stop itself
  const ownPitStop = ownsNotices(style?.ownPit, hud) || gtPitPanel;
  const thirdPartySkin = thirdPartySkinOf(preset, phone);
  const isThirdParty = thirdPartySkin !== null;
  const showDelta = Boolean(hud?.deltaBar && !phone && !lightsPhase && !freeRoam);
  const showRadar = hud?.radar !== false && !lightsPhase;
  // Split gaps (AI races, multiplayer) and weather sit under the top corner groups, not in the middle of the screen
  // The gaps to the cars either side move with the race: the strip watches the car itself
  const splitsNode =
    hud?.splitGaps !== false && !isThirdParty && !phone && !lightsPhase && !style?.ownSplits && race?.phase === "racing"
      ? live((t) => splitShape(t.race?.splits), (t) => <SplitGaps splits={t.race?.splits} variant="panel" />)
      : null;
  // The split gaps, and the car's damage once something is broken (a race's, or practice's with Practice damage on)
  const damage = race?.damage ?? telemetry.practiceDamage;
  // Drawn and named for the car's body: an open-wheeler's wings, a closed car's aero and bodywork
  const carClass = carClassCode(telemetry);
  // Damage that changes how the car drives, called out at the top middle for a few seconds: the widget alone was easy
  // to miss after a hit (quiet under the start lights and in the layout editor)
  const damageAlert = useDamageAlert(damage, telemetry.runId ?? 0, lightsPhase || editMode);
  const damageNode =
    damage && (!style?.ownDamage || touch) ? (
      <DamageWidget damage={damage} carClass={carClass} />
    ) : damage && style?.ownDamage ? (
      <div className="hidden compact:block">
        <DamageWidget damage={damage} carClass={carClass} />
      </div>
    ) : null;
  // The force-feedback strength the car drives with (its own, else the wheel's), while a wheel's force feedback is live
  const wheelSettings = props.displayPanel?.settings.wheel;
  const ffbGain = props.ffbMeter && wheelSettings ? (wheelSettings.ffbPerCar?.[props.vehicleModel]?.gain ?? wheelSettings.ffbGain) : null;
  const weatherNode = props.weather && !phone && !lightsPhase ? <WeatherBadge weather={props.weather} variant="panel" /> : null;
  const trackInfo = getTrackInfo(ACTIVE_TRACK_ID);
  // The lap board: large screens only (never with the touch pads or the phone layout), outside races, where the race's
  // own tower and split gaps sit, and where laps are driven. A leaf with plain props, so this frame's render passes it by
  const boardKeyName = props.keyNames?.board;
  const boardNode =
    props.onChangeBoardWidget && largeScreen && !phone && !race && !freeRoam ? (
      <div>
        <BoardWidget
          trackId={ACTIVE_TRACK_ID}
          trackName={trackInfo.name}
          vehicle={props.vehicleModel}
          driverName={props.displayPanel?.settings.profile.name ?? ""}
          realism="full"
          mode={hud?.boardWidget ?? "lapEnd"}
          onChangeMode={props.onChangeBoardWidget}
          keyName={boardKeyName && boardKeyName !== "—" ? boardKeyName : undefined}
        />
      </div>
    ) : null;
  // polish:A — the time trial's target sits where a race's split gaps would, the lap board under it
  const trial = props.trialPanel ?? null;
  const targetNode =
    (props.challengeTarget || trial) && !race && !phone ? (
      <ChallengeTargetPanel
        target={props.challengeTarget ?? null}
        upload={trial?.upload}
        onPostAgain={trial?.onPostAgain}
        onFlyingLap={trial?.onFlyingLap}
        flyingLapKey={trial?.flyingLapKey}
        permanent={trial?.permanent}
      />
    ) : null;
  // The hot lap's target sits where the time trial's does, and takes the lap board's read where the board is up
  const hotLapNode = props.hotLap && !race && !phone && !freeRoam ? <HotLapPanel {...props.hotLap} shared={boardNode !== null} /> : null;
  // Outside a race the damage sits above the target and the board, which keep their place
  const leftNode =
    splitsNode || damageNode || targetNode || hotLapNode || boardNode ? (
      <>
        {splitsNode}
        {damageNode}
        {targetNode}
        {hotLapNode}
        {boardNode}
      </>
    ) : null;

  const showChannels = !phone && hud?.engineeringTelemetry === true;
  const channelsNode =
    f12026 && showChannels ? (
      <div className="hidden sm:block">
        {live(LIVE_KEYS, (t) => (t.f12026 ? <F12026ChannelsPanel channels={t.f12026} aero={aeroReadout(t)} aids={aidsActive(t)} /> : null))}
      </div>
    ) : null;
  const showKeyHints = !phone && !style?.ownsBottomLeft;
  // Telemetry (and the styles with a trace of their own) have their own; a phone's thumbs sit where the trace would
  const showTrace = !phone && !style?.ownTrace && hud?.inputTrace === true;
  const scale = (hud?.scale ?? 1) * uiZoom;
  const { s: perfFit } = useBladeFit(scale);
  // Touch screens have no Esc key: with no touch controls up (they carry a pause button of their own), a menu button
  // takes a top corner, the top-left on the Phone HUD and else the top-right, and the layout's group there makes room.
  // Not in the HUD editor, which shows the parts where they are saved
  const coarsePointer = useCoarsePointer();
  const menuShown = coarsePointer && !touch && !editMode;
  const phoneLayout = usePhoneHudLayout(hudRootRef, phone, scale, touch, menuShown);
  // A touch player has no MFD: the Phone HUD's tyre panel opens a small pit and car sheet, while driving
  const sheetOffered = touchMfdOffered({
    phone, touch, live: hudMode === "live", hidden: hudHidden, watching: Boolean(props.watch), lights: lightsPhase,
    choices: Boolean((telemetry.pit && props.onChangePitStrategy) || (telemetry.liveTuner && props.onChangeLiveTuner)),
  });
  const touchMfd = useTouchMfd(hudRootRef, sheetOffered, phoneLayout ? { width: phoneLayout.noticeWidth, top: phoneLayout.noticeTop, height: phoneLayout.noticeHeight } : null);
  const noticePlace = touchMfd.notices;
  // A style's own top-centre group (under the virtual mirror when that is up): the notices start below it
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

  // A layout whose corners are full starts the MFD as its status pill (its `mfdFolded`)
  // The lap summary toast lifts itself above anything marked data-hud-avoid
  // (none in the guided lap: its button is the lesson's skip then, and a first drive has enough to look at)
  const mfdNode = props.onSkipGuidedLap ? undefined : (
    <div data-hud-avoid>
      <MultiPageMfd
        telemetry={telemetry}
        source={liveSource}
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
  const hidden = (hudMode === "hidden" && !editMode) || Boolean(props.watch);
  // System notices live in a separate portal. Keep camera and device updates below race control,
  // even as a second call arrives, the mirror moves or a phone rotates.
  const callsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const column = callsRef.current;
    if (!column || hidden || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const place = () => {
      const bottom = Math.ceil(column.getBoundingClientRect().bottom);
      root.style.setProperty("--lc-race-calls-bottom", `${bottom}px`);
    };
    const observer = new ResizeObserver(place);
    observer.observe(column);
    place();
    return () => {
      observer.disconnect();
      root.style.removeProperty("--lc-race-calls-bottom");
    };
  }, [hidden, mirrorTop, topClearance, scale, phoneLayout?.noticeTop, phoneLayout?.noticeScale]);
  // The off-track edge glow is drawn into the frame (the last render pass), not as a page layer over the canvas; it
  // hides with the HUD and during the start lights
  const offTrackGlow = telemetry.offTrack && !lightsPhase && !hidden && !freeRoam;
  const { onOffTrackGlow } = props;
  useEffect(() => {
    onOffTrackGlow?.(offTrackGlow);
    return () => onOffTrackGlow?.(false);
  }, [offTrackGlow, onOffTrackGlow]);
  // The results are up, or wait under the pause menu: what is behind them changes with them (the session's part)
  const resultsShown = showResults && Boolean(race) && !props.watch && !props.replay;
  const { onResultsShown } = props;
  useEffect(() => {
    onResultsShown?.(resultsShown);
    return () => onResultsShown?.(false);
  }, [resultsShown, onResultsShown]);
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
    <SoloSessionContext.Provider value={props.soloSession ?? (freeRoam ? "freeRoam" : "hotLap")}>
    <HudModeContext.Provider value={hudMode}>
    <HudSkinProvider skin={thirdPartySkin}>
    <HudRunProvider t={telemetry} sessionSeq={props.sessionSeq}>
    <HotHudProvider value={hotLayer}>
    {/* The corner groups keep clear of a notch and the home indicator, and past 2.4:1 (a 32:9 screen) they keep to
        a centred frame instead of the far edges. What belongs to the whole window is fixed to it instead. */}
    <div
      ref={hudRootRef}
      data-hud-root=""
      data-hud-menu-room={menuShown ? "" : undefined}
      inert={hudMode === "hidden" || Boolean(props.watch)}
      dir="ltr"
      className={`lc-safe-frame pointer-events-none fixed z-20 mx-auto max-w-[calc(100vh*2.4)] supports-[height:100dvh]:max-w-[calc(100dvh*2.4)] select-none p-3 sm:p-4 ${hidden ? "invisible" : ""} ${skinRootClass(thirdPartySkin) ?? ""}`}
    >
      {/* Proximity radar: centred just under the horizon, invisible until a car is within 25 m (shown with a sample blip in HUD edit mode) */}
      {(hud?.radar !== false || editMode) && !ownRadar && !hudHidden && !lightsPhase && !phone ? (
        <div
          className="absolute top-[58%] left-1/2 -translate-x-1/2 -translate-y-1/2"
          style={anchor(scale, "center")}
        >
          {/* Nothing is drawn until a car comes within 25 m: with none near, the blips cost no render */}
          <ProximityRadar
            forceVisible={editMode}
            blips={editMode && !telemetry.radar?.length ? [{ x: 2.2, z: -1.2, yaw: 0, color: "#ef4444" }] : telemetry.radar}
          />
        </div>
      ) : null}
      {/* A full-screen style (every layout: the game's own and the third-party ones): one layer. The run's laps, fuel
          use and clock live above it, so hiding the HUD or switching layout keeps them. Under V4 a driving layout
          shows only its own widgets, read from the sim's HUD frame like the TS car's telemetry; the canvas widgets
          (hud-canvas-layer.ts) are drawn by the Telemetry layout alone */}
      {hudHidden ? null : style ? (
        <style.component
          t={telemetry}
          deltaS={deltaS}
          map={hudMap}
          compound={tireCompound}
          revRange={revRangeOf(telemetry)}
          scale={scale}
          phoneLayout={phoneLayout}
          trackCode={trackInfo.country.slice(0, 3).toUpperCase()}
          ffb={props.ffbMeter ? <FfbMeter {...props.ffbMeter} /> : null}
          mfd={phone || touch ? undefined : mfdNode}
          phoneMap={hud?.phoneMap === true}
          tyreTap={sheetOffered ? { open: touchMfd.box !== null, toggle: touchMfd.toggle } : undefined}
          channels={phone || touch ? undefined : channelsNode}
          touch={touch}
          topInset={mirrorTop ?? undefined}
          lapInvalid={lapInvalid}
          towerGaps={hud?.towerGaps}
          mapMode={hud?.mapMode}
          leftExtra={leftNode}
          rightExtra={isThirdParty ? null : weatherNode}
          weather={!lightsPhase ? (props.weather ?? null) : null}
          showDeltaBar={showDelta}
          showRadar={showRadar}
          showTrace={hud?.inputTrace === true}
          cameraMode={cameraMode}
          carId={props.carId}
          gtLike={hud?.gtLike}
          netStats={race?.multiplayer ? props.peerStats : undefined}
          hudSettings={hud}
          ffbGain={ffbGain}
          limiterKey={props.keyNames?.pitLimiter}
          liveTelemetry={telemetrySource?.getSnapshot}
          sabHud={props.sabHud ?? null}
          menuRoom={menuShown ? TOUCH_MENU_ROOM : 0}
        />
      ) : (
        /* Fallback top-left: timing tower (race) and lap timing */
        <div className="absolute top-3 start-3 flex flex-col gap-2 sm:top-4 sm:start-4" style={anchor(scale, "top left")}>
          {race ? <TimingTower race={race} trackCode={trackInfo.country.slice(0, 3).toUpperCase()} gaps={hud?.towerGaps} /> : null}
          {freeRoam ? null : <LapPanel telemetry={telemetry} deltaS={deltaS} lapInvalid={lapInvalid} />}
          {leftNode}
          {weatherNode}
        </div>
      )}

      {touchMfd.box ? (
        <TouchMfdSheet mfd={touchMfd} t={telemetry} source={liveSource} onPit={props.onChangePitStrategy} onTune={props.onChangeLiveTuner} />
      ) : null}

      {/* The race's broadcast: driver cards and the battle strip, in an offline AI race (a career round's named by its
          context); kept mounted through a pause so it loses nothing, shown on the live HUD only. Not on a phone's
          screen or under the touch controls, where its corner is the controls' */}
      {race && !race.multiplayer && hud?.raceEventCards !== false && hudMode !== "results" && !phone && !touch ? (
        live((t) => [t.race && playerDriving(t.race), t.aiAutopilot], (t) =>
          t.race ? (
            <RaceBroadcast
              race={t.race}
              context={props.preRaceShow?.ui.context ?? null}
              shown={hudMode === "live" && !hudHidden && !lightsPhase}
              scale={scale}
              layout={preset}
              playerDriving={!props.watch && !props.replay && !t.aiAutopilot && playerDriving(t.race)}
            />
          ) : null,
        )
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
      <div
        data-touch-ignore=""
        className="absolute top-4 left-1/2 w-max max-w-[calc(100cqw-2rem)] -translate-x-1/2"
        style={
          phoneLayout
            ? { top: noticePlace?.top ?? phoneLayout.noticeTop, left: noticePlace?.x, maxWidth: (noticePlace?.width ?? phoneLayout.noticeWidth) / phoneLayout.noticeScale }
            : mirrorTop !== null
            ? { top: `calc(${mirrorTop + Math.round(topClearance * scale)}px - env(safe-area-inset-top, 0px))` }
            : topClearance
              ? { top: `${16 + Math.round(topClearance * scale)}px` }
              : undefined
        }
      >
      <div ref={callsRef} className={`flex flex-col items-center ${phone ? "gap-1" : "gap-2"}`} style={phoneLayout ? { transformOrigin: "top center", transform: `scale(${phoneLayout.noticeScale})` } : anchor(scale, "top center")}>
        {/* A free-roam map's speed traps and sprints: first, so a notice that comes under them never moves them */}
        {freeRoam && !props.replay && !props.watch && !hudHidden ? <StreetEventsHud compact={compactNotices} /> : null}
        {/* The gantry counts down and a rolling start shows the pace speed: live while either runs, idle otherwise */}
        {live(
          (t) => (t.race && (t.race.phase === "lights" || t.race.rollingFormation) ? null : [Boolean(t.race), t.race?.phase, t.startReactionMs]),
          (t) => <StartLights race={t.race} speedKmh={t.speedKmh} reactionMs={t.startReactionMs} ownLightsS={gtRing ? WAIT_TICKS : undefined} />,
        )}
        {/* A flying lap's lead-in: 3, 2, 1 as the car comes up to its start, then GO as it is the driver's (sim/lead-in.ts) */}
        {props.replay || props.watch ? null : <LeadInCountdown compact={compactNotices || phone} />}
        {props.guidedLap ?? null}
        {/* GT-Like's countdown ring in the gantry's place, the grid and launch notices under it */}
        {gtRing ? <GtCountdown t={telemetry} beeps={gtLike.countdownBeeps} /> : null}
        {props.gridRulesBanner ?? null}
        {race?.raceFuel && (lightsPhase || rollingPhase) ? <RaceFuelNote fuel={race.raceFuel} /> : null}
        {telemetry.qualifying ? <QualifyingClock q={telemetry.qualifying} /> : null}
        {/* The clock to a scheduled race's lights while the player waits for its grid (cleared with the other panels) */}
        {startCue.clock && startNotice && !hudHidden ? <StartClock notice={startNotice} /> : null}
        {/* The grid qualifying set, while it stands before the first red light */}
        {lightsPhase && race?.qualifying && race.countdownS ? <QualifyingGrid rows={race.qualifying} /> : null}
        {/* The ±1 s ribbon sits under every preset except the Phone HUD, whose gear and speed own this spot, and the
            layouts that show the delta up here themselves */}
        {showDelta && !style?.ownDeltaBar && !rollingPhase ? <DeltaBar deltaS={deltaS} runId={telemetry.runId ?? 0} /> : null}
        {/* The race's last lap, called as the leader starts it (mounted through the lights, which arm it) */}
        {/* It ends on its own clock: under the hot writer this layer does not render again to end it */}
        {race ? <FinalLapNotice race={race} /> : null}
        {!lightsPhase && !ownCalls ? (
          live(
            // An excursion under judgement, or a place owed back, counts down; the strike card itself does not
            (t) =>
              t.trackLimits?.pending || t.race?.giveBack
                ? null
                : [offTrackHeld(t), Boolean(t.race), Boolean(t.race?.yellow || t.race?.vsc), t.trackLimits?.warnings, t.trackLimits?.strikesPerPenalty, t.trackLimits?.penaltyS, t.trackLimits?.message?.atMs, t.trackLimits?.message?.kind],
            (t) => (
              <RaceControlBanner
                status={t.trackLimits}
                offTrack={!freeRoam && offTrackHeld(t)}
                race={Boolean(t.race)}
                yellow={Boolean(t.race?.yellow || t.race?.vsc)}
                yellowGiveBack={t.race?.giveBack}
                compact={compactNotices}
                show={raceMessages}
              />
            ),
          )
        ) : null}
        {!lightsPhase && !freeRoam ? (
          <WrongWayNotice
            t={telemetry}
            lapLengthM={track.totalLengthM}
            active={!props.replay && !props.watch && !getActivePointToPoint()}
            compact={compactNotices}
          />
        ) : null}
        {/* The car is not taking the steering and pedals (the free camera, the autopilot): what gives it back (#432) */}
        {live(
          (t) => [t.aiAutopilot, t.drivingInput, t.race ? playerDriving(t.race) : true],
          (t) => (
            <InputOffNotice
              notice={inputOffNotice({
                cameraMode,
                autopilot: t.aiAutopilot,
                own: !props.replay && !props.watch && !paused && !props.seatPanel,
                flagged: t.race ? !playerDriving(t.race) : false,
                device: t.drivingInput,
                freeCameraKey: props.keyNames?.freeCamera,
                autopilotKey: props.keyNames?.autopilot,
                freeCameraButton: props.freeCameraButtons,
              })}
              compact={compactNotices}
            />
          ),
        )}
        {/* A room's race director's flag over the race, and a drive-through or stop-go to serve (its speed moves) */}
        {!lightsPhase && race ? live((t) => t.race?.raceFlag || t.race?.toServe ? null : [], (t) => (t.race ? <RaceFlagBanner race={t.race} speedKmh={t.speedKmh} compact={compactNotices} /> : null)) : null}
        {!lightsPhase && telemetry.pit && !ownPitStop
          ? live((t) => {
              const p = t.pit;
              return p && p.phase !== "track" ? null : [p?.phase, p?.limiterOn, p?.limiterOn && p.overLimit, p?.limitKmh, p?.stopsMade, p?.stopsRequired];
            }, (t) => (t.pit ? <PitStopOverlay telemetry={t} compact={phone} limiterKey={touch ? undefined : props.keyNames?.pitLimiter} /> : null))
          : null}
        {/* The player's tyre call when the road asks for another tyre (playtest 4 Dec 2026, #5) */}
        {!lightsPhase
          ? live((t) => [t.pit?.phase, t.race?.phase, Boolean(t.pit) && Math.abs(t.speedKmh) > 15], (t) => <TyreCallChip telemetry={t} compound={tireCompound} waterMm={props.weather?.waterMm} compounds={props.tyreCompounds} />)
          : null}
        {/* Low fuel, in every layout: once under 1.5 laps of the measured use, once under half a lap */}
        {!lightsPhase ? <LowFuelNotice t={telemetry} active={!props.replay && !props.watch} compact={compactNotices} /> : null}
        {live((t) => t.recovery ? null : [], (t) => <RecoveryPrompt t={t} active={!props.replay && !props.watch} compact={compactNotices} />)}
        {props.careerChip ?? null}
        {!lightsPhase && race && !ownCalls ? live(
          // The shell holds its last structural commit between flag changes. The driver still needs the live VSC delta.
          (t) => t.race?.vsc ? [t.race.vsc.deltaS, t.race.vsc.graceS > 0] : [],
          (t) => t.race ? (
            <RaceIncidentFeed
              messages={t.race.raceControl}
              yellow={t.race.yellow && !directorFlagBanner(t.race.raceFlag)}
              doubleYellow={t.race.doubleYellow}
              blueFlag={t.race.blueFlag}
              blueFlagWarn={t.race.blueFlagWarn}
              lappedAhead={t.race.lappedAhead}
              vsc={t.race.vsc}
              compact={compactNotices}
              show={raceMessages}
            />
          ) : null,
        ) : null}
        {!lightsPhase ? <DamageAlert event={damageAlert} carClass={carClass} /> : null}
        {aeroNoticeNow ? (
          <RaceNotice tone={aeroSkinTone} compact={compactNotices} icon={aeroNoticeNow.icon ?? "drsOpen"}
            label={aeroNoticeNow.badge} text={aeroNoticeNow.text} />
        ) : null}
        {/* Under the driving notices in the same column: stacked, never over them */}
        <QualityNotice notice={props.qualityNotice ?? null} />
        {showLaunchHint && !race ? <RaceNotice tone="accent" compact={compactNotices} icon="play" text={launchHintText} /> : null}
        {pedalsNotice ? (
          <span className="pointer-events-auto">
            {isThirdParty ? (
              <SkinButton
                onClick={() => props.onOpenControls?.()}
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
                onClick={() => props.onOpenControls?.()}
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
        {mouseSteerEnabled ? (
          isThirdParty ? (
            <SkinPanel cut="sm" innerClassName="flex flex-col items-center gap-1.5 px-4 py-2">
              <span className={`text-[10px] font-bold uppercase ${mousePedalsWaiting ? skinCss.inkCaution : skinCss.inkInfo}`}>
                {mouseSteerLabel}
              </span>
              <span className="flex items-center gap-2.5">
                <span className={`relative h-2 w-44 overflow-hidden ${skinCss.bgDeep} ${skinCss.radiusSm}`}>
                  <span className={`absolute inset-y-0 left-1/2 w-px ${skinCss.fillDim}`} />
                  <HudReading
                    className={`absolute inset-y-0 w-2.5 -translate-x-1/2 ${skinCss.radiusSm} ${skinCss.fillInfo}`}
                    fields={[{ to: "style:left", read: () => `${50 + mouseSample().steering * 48}%` }]}
                  />
                </span>
                {mousePedalsEnabled ? (
                  <span className={`relative h-7 w-2 overflow-hidden ${skinCss.bgDeep} ${skinCss.radiusSm}`}>
                    <HudReading
                      className={`absolute inset-x-0 bottom-1/2 h-1/2 origin-bottom ${skinCss.fillGain}`}
                      fields={[{ to: "style:transform", read: () => `scaleY(${Math.max(0, mousePedal())})` }]}
                    />
                    <HudReading
                      className={`absolute inset-x-0 top-1/2 h-1/2 origin-top ${skinCss.fillLoss}`}
                      fields={[{ to: "style:transform", read: () => `scaleY(${Math.max(0, -mousePedal())})` }]}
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
                  <HudReading className="absolute inset-0" fields={[{ to: "style:transform", read: () => `translateX(${mouseSample().steering * 48}%)` }]}>
                    <span className="absolute inset-y-0 left-1/2 w-2.5 -translate-x-1/2 rounded-full" style={{ backgroundColor: HUD_INFO }} />
                  </HudReading>
                </span>
                {/* The mouse pedals: throttle fills up from the middle line, brake down, scaled so nothing lays out */}
                {mousePedalsEnabled ? (
                  <span className="relative h-7 w-2 overflow-hidden rounded-full bg-lc-titanium">
                    <HudReading
                      className="absolute inset-x-0 bottom-1/2 h-1/2 origin-bottom"
                      style={{ backgroundColor: HUD_THROTTLE }}
                      fields={[{ to: "style:transform", read: () => `scaleY(${Math.max(0, mousePedal())})` }]}
                    />
                    <HudReading
                      className="absolute inset-x-0 top-1/2 h-1/2 origin-top"
                      style={{ backgroundColor: HUD_BRAKE }}
                      fields={[{ to: "style:transform", read: () => `scaleY(${Math.max(0, -mousePedal())})` }]}
                    />
                    <span className="absolute inset-x-0 top-1/2 h-px bg-lc-chalk/40" />
                  </span>
                ) : null}
              </span>
            </div>
          )
        ) : null}
      </div>
      </div>

      {/* With the HUD hidden too: without it a touch screen has no way to the pause menu. Not behind a phone's results card,
          which fills the screen and would leave half a button showing: its Close brings this back */}
      {menuShown && !(phone && hudMode === "results")
        ? live(
            (t) => [touchMenuMayFade(t)],
            (t) => <TouchMenuButton label={words.menu} corner={phone ? "left" : "right"} mayFade={hudMode === "live" && touchMenuMayFade(t)} onPress={props.onTogglePause} />,
          )
        : null}

      {/* A manual start's checklist on the right edge, between the right-hand corners, as the F1 games place it: the
          centre stays the lights' own */}
      <div className="pointer-events-none absolute top-1/2 end-3 -translate-y-1/2 sm:end-4">
        <div style={anchor(scale, "center right")}>
          {/* The manual start's checklist, while the car waits on the grid holding the clutch */}
          {live(
            (t) => (t.start ? null : [false]),
            (t) => <LaunchCue telemetry={t} hudHidden={hudHidden} />,
          )}
        </div>
      </div>

      {hudHidden ? null : (
      <>
      {/* Bottom-left: LibreCorsa badge and key hints */}
      {/* data-hud-floor: the lap board above this corner keeps clear of it */}
      <div data-hud-floor className="absolute bottom-3 start-3 flex flex-col items-start gap-2 sm:bottom-4 sm:start-4" style={anchor(scale, "bottom left")}>
        {showKeyHints ? (
          <div
            className={`${style ? "2xl:flex" : "sm:flex"} hidden flex-wrap items-center gap-x-3 gap-y-2 rounded-lc-row py-1.5 pe-3 ps-2 text-[12px] font-bold text-lc-chalk ${HUD_GLASS}`}
          >
            <LibreCorsaLogo variant="mark" className="h-5.5 w-5.5" />
            {inputMode === "pad" ? (
              <span className="inline-flex items-center gap-1.5">
                <PadGlyph button="menu" family={padFamily} />
                {words.keyMenu}
              </span>
            ) : null}
            {(inputMode === "pad" ? [] : [
              ["menu", "ESC", words.keyMenu],
              ["camera", props.keyNames?.camera ?? "C", words.keyCamera],
              ["line", props.keyNames?.racingLine ?? "R", words.keyLine],
              ["restart", props.keyNames?.restart ?? "Bksp", words.keyRestart],
              // The lap board's key, while there is one on screen
              ...(boardNode && boardKeyName && boardKeyName !== "—" ? [["board", boardKeyName, words.keyBoard]] : []),
              // Headlights toggle key while dark, lit, or manually overridden
              ...(props.keyNames?.headlights &&
              props.keyNames.headlights !== "—" &&
              (props.weather?.headlightsAutoOn ||
                props.weather?.headlightsOn ||
                (props.weather?.headlightMode && props.weather.headlightMode !== "auto"))
                ? [["lights", props.keyNames.headlights, words.keyLights]]
                : []),
            ]).map(([id, k, label]) => (
              <span key={id} className="inline-flex items-center gap-1.5">
                <KeyCap>{k}</KeyCap>
                {label}
              </span>
            ))}
          </div>
        ) : null}
      </div>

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

      {/* Bottom-centre: the optional input trace (above the style's strip or dash), independently movable in the HUD editor */}
      {showTrace ? (
        <div
          className="absolute bottom-3 left-1/2 -translate-x-1/2 sm:bottom-4"
          style={style ? { bottom: Math.round(style.bottomClearance * scale) } : undefined}
        >
          <div className="flex flex-col items-center gap-2" style={anchor(scale, "bottom center", "input-trace")}>
            <div className="hidden sm:block">
              {/* The trace takes a sample on every commit: it follows the car itself */}
              {live(LIVE_KEYS, (t) => {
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
              })}
            </div>
          </div>
        </div>
      ) : null}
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

      {/* Settings > Display > Graphics: the performance overlay, with the HUD hidden too. It lines up with the lap timing
          box, its right edge and its fit to the window: Basic's line above the box, the fuller ones under it, and on any
          layout clear of the boxes in that column (use-perf-place.ts). On a phone
          all three sit under the lap time (Advanced under the speed too), clear of the pads. The HUD editor moves and
          sizes it. It reads in the page's direction (the HUD itself is left to right). Under everything else the HUD
          draws (outside the editor): a flag, a penalty or a start cue is never behind it */}
      {hud && hud.perfOverlay !== "off" ? (
        <div
          dir={pageDir}
          className={`absolute ${editMode ? "z-[60]" : "-z-10"} ${phone ? `end-1.5 ${hud.perfOverlay === "advanced" ? "top-[4.75rem]" : "top-14"}` : ""}`}
          style={
            phone
              ? anchor(scale, "top right", "performance")
              : {
                  right: EDGE,
                  top: hud.perfOverlay === "basic" ? 0 : `calc(${EDGE} + ${Math.round(168 * perfFit)}px)`,
                  ...anchor(perfFit, "top right", "performance"),
                }
          }
        >
          <PerfOverlay level={hud.perfOverlay} phone={phone} />
        </div>
      ) : null}

      {props.touchControls && touchCar ? (
        <div className="pointer-events-auto">
          <TouchControls
            {...props.touchControls}
            car={touchCar}
            hudLayout={preset}
            hudScale={scale}
            phoneHud={phone}
            parts={touchParts}
            editing={editMode}
          />
        </div>
      ) : null}

      {/* Mounted only while it can take input: under the pause menu, a replay or the layout editor it would be a second
          focus owner */}
      {showResults && race && !hidden && !editMode ? (
        <div dir={pageDir} className="pointer-events-auto">
          <RaceResults
            race={race}
            trackName={trackInfo.name}
            onClose={handleCloseResults}
            onRestart={props.onRestartRace}
            onWatchReplay={props.onWatchReplay}
            saveReplay={props.saveReplay}
            onBackToLobby={props.onBackToLobby}
            backLabel={props.backToLobbyLabel}
            trackLimitStrikes={telemetry.trackLimits?.totalStrikes ?? 0}
            history={props.raceEnd?.history}
            nextRace={props.raceEnd?.nextRace}
            series={props.raceEnd?.series}
            report={props.raceEnd?.report}
            exportResults={props.raceEnd?.exportResults}
            support={props.raceEnd?.support}
          />
        </div>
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
    {podiumStage === "board" && !paused && props.raceEnd && race ? (
      <PodiumBoard
        race={race}
        context={props.raceEnd.podium.context ?? null}
        trackName={trackInfo.name}
        timeS={props.raceEnd.podiumTimeS ?? noPodiumTime}
        onClose={props.watch?.broadcast ? undefined : props.raceEnd.onSkipPodium}
      />
    ) : null}

    <CameraToast
      cameraMode={cameraMode}
      active={!paused && !props.seatPanel && !podiumUp && !showUp}
      freeCameraKey={props.keyNames?.freeCamera}
    />
    <MuteToast
      muted={props.isMuted}
      active={!paused && !props.seatPanel && !podiumUp && !showUp}
      muteKey={props.keyNames?.mute}
    />
    <DriveModeToast
      modes={telemetry.liveTuner?.driveModes}
      mode={telemetry.liveTuner?.driveMode}
      active={!paused && !props.seatPanel && !podiumUp && !showUp && !props.replay}
    />

    {/* (not over the podium, which names the cars itself) */}
    {props.watch && !paused && !props.replay && !podiumUp ? (
      <div dir={pageDir}>
        {/* The race as it stands this frame (the snapshot's own is only sent again when its shape changes, and the
            shared layer only renders when its own layout moves) */}
        {live(LIVE_KEYS, (t) => (props.watch ? <WatchHud {...props.watch} race={props.watch.race ? (t.race ?? props.watch.race) : undefined} /> : null))}
      </div>
    ) : null}

    {/* Instant replay: only what belongs to it shows (under the pause menu, nothing) */}
    {props.replay && !paused ? (
      <ReplayLayer
        replay={{ ...props.replay, freeCameraKeyLabel: props.keyNames?.freeCamera }}
        view={props.replayView ?? null}
        context={props.preRaceShow?.ui.context ?? props.raceEnd?.podium.context ?? null}
        venue={trackInfo.name}
      />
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

    {/* Free roam's quick menu (FreeRoamQuickMenu.tsx): over the drive, not part of the HUD's layouts */}
    {freeRoam && !props.replay && !props.watch && !props.watching && props.displayPanel ? (
      <FreeRoamQuickMenu
        live={hudMode === "live" || Boolean(props.preparingLights)}
        scale={scale}
        phone={phone}
        settings={props.displayPanel.settings}
        onChangeSettings={props.displayPanel.onChangeSettings}
        cameraMode={cameraMode}
        onSelectCamera={props.onSelectCamera}
        carId={props.carId}
        onChangeCar={props.raceRunning || telemetry.race?.multiplayer ? undefined : props.onChangeCar}
        conditions={
          props.conditionsPanel && !props.conditionsPanel.hostControlled && !props.conditionsPanel.roundControlled && !props.conditionsPanel.trialControlled
            ? props.conditionsPanel
            : undefined
        }
        guest={Boolean(props.lobby || telemetry.race?.multiplayer) && props.isHost !== true}
        onSkipTrack={props.onSkipTrack}
        onOpenSettings={props.onOpenSettingsFromDrive}
      />
    ) : null}

    {/* In a headset the pause menu is the headset's HUD panel: this one would take the pad's presses unseen */}
    {paused && !editMode && !props.pauseMenuOff && !props.displayPanel?.vrActive ? (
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
    </HudModeContext.Provider>
    </SoloSessionContext.Provider>
  );
};
