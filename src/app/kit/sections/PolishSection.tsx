"use client";

import React, { useState } from "react";
import {
  AchievementTile,
  Button,
  Card,
  CountingNumber,
  Disclosure,
  EmptyState,
  IconButton,
  LeaderboardRow,
  MedalBadge,
  Meter,
  NavList,
  RollingText,
  Segmented,
  SettingRow,
  Skeleton,
  SkeletonText,
  Slider,
  Stagger,
  StatusBanner,
  Stepper,
  StreakTile,
  Tabs,
  Toggle,
  type StatusBannerTone,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";

function Group({ title, caption, children }: { title: string; caption: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-5">
      <div className="flex max-w-[80ch] flex-col gap-2">
        <h2 className="lc-h2">{title}</h2>
        <p className="lc-hint m-0 text-[13px]">{caption}</p>
      </div>
      {children}
    </section>
  );
}

const MODES = [
  { id: "practice", label: "Practice" },
  { id: "qualifying", label: "Qualifying" },
  { id: "race", label: "Race" },
  { id: "endurance", label: "Endurance" },
] as const;

const SETUP_TABS = ["Aero", "Gearbox", "Suspension", "Dampers", "Brakes", "Tyres", "Electronics", "Fuel"].map((label) => ({
  id: label.toLowerCase(),
  label,
}));

const CATEGORIES = [
  { id: "display", label: "Display", icon: <Icon name="display" /> },
  { id: "graphics", label: "Graphics", icon: <Icon name="graphics" /> },
  { id: "audio", label: "Audio", icon: <Icon name="audio" />, count: 3, countLabel: "3 changed" },
  { id: "controls", label: "Controls", icon: <Icon name="controls" /> },
  { id: "assists", label: "Assists", icon: <Icon name="assists" /> },
];

/** The player's line: it wears the "You" tag */
const PLAYER = "A. Rivera";
const DRIVERS = ["M. Okafor", "L. Brandt", "A. Rivera", "S. Ferreira", "K. Tanaka", "R. Haddad", "J. Lindqvist", "A. Novak"];
const CARS = ["Porsche 911 GT3 R", "BMW M4 GT3", "Ferrari 296 GT3", "Audi R8 LMS", "McLaren 720S GT3", "Lamborghini Huracán", "Mercedes-AMG GT3", "Aston Martin Vantage"];

interface Entry {
  name: string;
  car: string;
  best: number;
  change: number;
}

const START: Entry[] = DRIVERS.map((name, i) => ({ name, car: CARS[i], best: 102.318 + i * 0.211 + (i % 3) * 0.05, change: 0 }));

const lapText = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(3).padStart(6, "0")}`;
};

/** A lap's worth of new times: everyone a little faster or slower, the order re-sorted, the places moved counted */
function nextLap(entries: Entry[]): Entry[] {
  const before = new Map(entries.map((e, i) => [e.name, i]));
  const next = entries.map((e) => ({ ...e, best: Math.max(100.9, e.best - Math.random() * 0.45 + 0.08) }));
  next.sort((a, b) => a.best - b.best);
  return next.map((e, i) => ({ ...e, change: (before.get(e.name) ?? i) - i }));
}

const BANNERS: readonly { tone: StatusBannerTone; text: string }[] = [
  { tone: "info", text: "I found 3 new liveries for this car." },
  { tone: "good", text: "Your setup is saved." },
  { tone: "warn", text: "The track is drying: slicks will be faster in a few laps." },
  { tone: "bad", text: "I could not reach the leaderboard. Your lap is kept and will be sent later." },
];

export function PolishSection() {
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("race");
  const [tab, setTab] = useState("suspension");
  const [cat, setCat] = useState("graphics");
  const [laps, setLaps] = useState(12);
  const [lapsLocked, setLapsLocked] = useState(false);
  const [streakShown, setStreakShown] = useState(0);
  const [credits, setCredits] = useState(48_250);
  const [lap, setLap] = useState(102.811);
  const [fill, setFill] = useState(0.42);
  const [mirrors, setMirrors] = useState(true);
  const [wing, setWing] = useState(4);
  const [brake, setBrake] = useState(56.5);
  const [ffb, setFfb] = useState(100);
  const [board, setBoard] = useState(START);
  const [entrance, setEntrance] = useState(0);
  const [banner, setBanner] = useState(0);
  const [loading, setLoading] = useState(false);
  const fastest = Math.min(...board.map((e) => e.best));

  return (
    <div className="flex flex-col gap-14">
      <Group
        title="Press, release, choose"
        caption="A press lands at once and sinks the part a touch (the main action a little more, a tile a little less); letting go settles it back on the spring. The chosen option is one marker that glides to a new choice made by a click or a shoulder button, and lands at once under the keys or a pad, as the cursor always does. Try both: click along these, then tab in and use the arrows."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="One chosen marker" bodyClassName="gap-4">
            <Segmented aria-label="Session type" options={MODES} value={mode} onChange={setMode} />
            <Tabs aria-label="Setup sections" tabs={SETUP_TABS} value={tab} onChange={setTab} wrap size="sm" />
            <div className="max-w-72">
              <NavList aria-label="Settings categories" items={CATEGORIES} value={cat} onChange={setCat} navZone="polish-nav" />
            </div>
          </Card>
          <Card title="Measured inside a zoomed menu" description="The same parts at 150 % (the CSS zoom the menus use for the player's interface size): the marker still sits on its option." bodyClassName="gap-4">
            <div className="lc-ui-zoom origin-top-left" style={{ zoom: 1.5 }}>
              <div className="flex flex-col gap-3">
                <Segmented aria-label="Session type, zoomed" options={MODES.slice(0, 3)} value={mode === "endurance" ? "race" : mode} onChange={setMode} size="sm" />
                <Tabs aria-label="Setup sections, zoomed" tabs={SETUP_TABS.slice(0, 3)} value={SETUP_TABS.slice(0, 3).some((t) => t.id === tab) ? tab : "aero"} onChange={setTab} size="sm" navZone="polish-zoom-tabs" />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="primary" data-sound="start">Drive</Button>
              <Button>Garage</Button>
              <Button variant="ghost">Skip</Button>
              <Button variant="danger">Delete</Button>
              <IconButton aria-label="Favourite" icon={<Icon name="favourite" />} variant="secondary" />
              <Button loading={loading} onClick={() => setLoading(true)}>
                {loading ? "Saving" : "Save"}
              </Button>
              {loading ? (
                <Button variant="ghost" size="sm" onClick={() => setLoading(false)}>
                  Stop
                </Button>
              ) : null}
            </div>
          </Card>
        </div>
      </Group>

      <Group
        title="Numbers that move"
        caption="Every changing number is tabular, so its width holds. A value stepped a notch at a time rolls the digits that changed (up when it rises); a total that jumps counts to its new value. Reduced motion fades the roll and jumps the count; iOS shows the new number at once."
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Steps roll" bodyClassName="gap-1">
            <SettingRow label="Race laps" hint="Hold a button: it quickens" disabled={lapsLocked} disabledReason="Locked by the timed race">
              <Stepper value={laps} onChange={setLaps} min={1} max={99} />
            </SettingRow>
            <SettingRow label="Timed race" hint="Locks the laps; try it while holding a button">
              <Toggle checked={lapsLocked} onChange={setLapsLocked} />
            </SettingRow>
            <SettingRow label="Rear wing" hint="Seven steps: each one a tick">
              <Slider value={wing} onChange={setWing} min={0} max={6} format={(v) => `${v}`} />
            </SettingRow>
            <SettingRow label="Brake bias" hint="Fine steps; drag to see the value ride over the thumb">
              <Slider value={brake} onChange={setBrake} min={50} max={70} step={0.5} unit=" %" defaultValue={56} />
            </SettingRow>
          </Card>
          <Card title="A lap time" bodyClassName="gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="lc-lbl">Last lap</span>
              <RollingText text={lapText(lap)} value={-lap} className="lc-data text-[28px] text-lc-chalk" />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => setLap((v) => Math.max(100, v - 0.2 - Math.random() * 0.4))}>
                Faster lap
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setLap((v) => v + 0.3 + Math.random() * 0.6)}>
                Slower lap
              </Button>
            </div>
          </Card>
          <Card title="A total" bodyClassName="gap-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="lc-lbl">Credits</span>
              <CountingNumber
                value={credits}
                duration="scene"
                className="lc-data text-[28px] text-lc-chalk"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" onClick={() => setCredits((c) => c + 1_250)}>
                Win 1,250
              </Button>
              <Button size="sm" onClick={() => setCredits((c) => Math.max(0, c - 18_000))}>
                Buy a car
              </Button>
            </div>
          </Card>
        </div>
      </Group>

      <Group
        title="Timing tower"
        caption="Leaderboard lines as a timing screen draws them: the podium's metal at the leading edge, the places moved in gain and loss colours, the player's line in volt and tagged You, the fastest time in purple behind a stopwatch, so no colour stands alone. A new place rolls in. The list comes in one line after another, capped so a long list is no slower."
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Card
            title="Qualifying"
            action={
              <>
                <Button size="sm" variant="ghost" onClick={() => setEntrance((n) => n + 1)}>
                  Replay entrance
                </Button>
                <Button size="sm" onClick={() => setBoard((b) => nextLap(b))}>
                  Next lap
                </Button>
              </>
            }
          >
            <Stagger key={entrance} as="ol" className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label="Qualifying order">
              {board.map((e, i) => (
                <LeaderboardRow
                  key={e.name}
                  as="li"
                  position={i + 1}
                  name={e.name}
                  detail={e.car}
                  time={lapText(e.best)}
                  gap={i === 0 ? "" : `+${(e.best - board[0].best).toFixed(3)}`}
                  change={e.change}
                  player={e.name === PLAYER}
                  fastest={e.best === fastest}
                />
              ))}
            </Stagger>
          </Card>
          <div className="flex min-w-0 flex-col gap-4">
            <Card title="Medals" bodyClassName="flex-row flex-wrap items-center gap-3">
              <MedalBadge place={1} size="lg" />
              <MedalBadge place={2} size="lg" />
              <MedalBadge place={3} size="lg" />
              <MedalBadge place={1} size="lg" locked />
              <MedalBadge place={2} size="md" />
              <MedalBadge place={3} size="sm" />
            </Card>
            <AchievementTile icon="podium" title="First podium" description="Finish in the top three of a race" unlocked metal={3} detail="Earned 12 March, Spa" />
            <AchievementTile icon="flyingLap" title="Ten clean laps" description="Ten laps in a row inside track limits" progress={{ done: 7, total: 10 }} />
            <StreakTile
              key={streakShown}
              value={9}
              label="days in a row"
              history={[true, true, false, true, true, true, true, true, true, true, true, true]}
              detail="Best run: 14 days"
            />
            <div>
              {/* The page's own HTML shows the streak as it stands; one mounted here counts up from 0 */}
              <Button size="sm" variant="ghost" onClick={() => setStreakShown((n) => n + 1)}>
                Show the streak again
              </Button>
            </div>
          </div>
        </div>
      </Group>

      <Group
        title="Fills, arrivals, loading"
        caption="A meter slides to its new reading on the house curve, never a spring (a reading must not overshoot), with a thin lit leading edge. A message rises a few pixels into place. Revealed rows come in one after another; the layout snaps open, so nothing below slides. A skeleton carries a faint sheen, moved on transform only and still under reduced motion."
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Meters and switches" bodyClassName="gap-3">
            <Meter label="Fuel" value={fill} tone="good" />
            <Meter label="Tyre wear" value={1 - fill} tone="warn" />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => setFill((v) => Math.max(0, v - 0.15))}>
                Use fuel
              </Button>
              <Button size="sm" onClick={() => setFill((v) => Math.min(1, v + 0.2))}>
                Refuel
              </Button>
            </div>
            <SettingRow label="Mirrors" changed={!mirrors} onReset={() => setMirrors(true)}>
              <Toggle checked={mirrors} onChange={setMirrors} />
            </SettingRow>
            <SettingRow label="Force feedback" changed={ffb !== 100} onReset={() => setFfb(100)}>
              <Slider value={ffb} onChange={setFfb} min={0} max={150} step={5} unit=" %" mark={{ value: 100, label: "100%" }} />
            </SettingRow>
          </Card>
          <Card title="Messages and more" bodyClassName="gap-3">
            <Button size="sm" onClick={() => setBanner((b) => (b + 1) % BANNERS.length)}>
              Next message
            </Button>
            <StatusBanner tone={banner >= 0 ? BANNERS[banner].tone : "info"} emptyClassName="-mt-3">
              {banner >= 0 ? <span key={banner}>{BANNERS[banner].text}</span> : null}
            </StatusBanner>
            <Disclosure count={3}>
              <SettingRow label="Wheel rotation">
                <Stepper value={laps * 30} onChange={(v) => setLaps(Math.round(v / 30))} min={30} max={1080} step={30} />
              </SettingRow>
              <SettingRow label="Linearity">
                <Toggle checked={mirrors} onChange={setMirrors} />
              </SettingRow>
              <SettingRow label="Deadzone">
                <Slider value={wing} onChange={setWing} min={0} max={6} />
              </SettingRow>
            </Disclosure>
          </Card>
          <Card title="Loading and empty" bodyClassName="gap-3">
            <div className="flex items-center gap-3">
              <Skeleton shape="circle" className="size-10" />
              <SkeletonText lines={2} className="flex-1" />
            </div>
            <Skeleton className="h-20 w-full" />
            <EmptyState icon={<Icon name="ghost" />} action={<Button size="sm">Find a ghost</Button>}>
              No ghosts on this circuit yet. Set a lap and I will keep it here.
            </EmptyState>
          </Card>
        </div>
      </Group>
    </div>
  );
}
