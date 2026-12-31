/**
 * Driven-car reads, force routing, steering handoffs and MFD input under V4.
 *
 *  1. The cool-down after the flag (cool-down.ts) judges whether the car is getting round, or has left the road, on the
 *     car it is given: V4's speed and place across the road while V4 draws the car, with the autopilot it switches still
 *     the TS car's.
 *  2. The page: the cool-down is given V4's car while V4 draws it, the hill climb's run end V4's place and speed, and the
 *     rolling start's speeding V4's speed.
 *
 * Run: npx tsx src/lib/v4-driven-car-reads-test.ts
 */
import { readFileSync } from "node:fs";
import { CoolDown } from "./sim/cool-down";
import { DEFAULT_STEERING_ASSIST } from "./sim/steering-assist";
import { rebaseMouse, V4SteeringSource } from "./input/v4-drive-routing";
import { v4FfbWanted } from "./input/v4-ffb";
import { CarTab } from "@/components/hud/mfd/CarTab";
import type { MfdLook } from "@/components/hud/mfd/look";
import type { MfdText } from "@/components/hud/mfd/text";
import type { CarTelemetry, ControlInputs, LiveTunerState } from "@/types/f1";
import { Children, isValidElement, type ReactNode } from "react";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

// 1. The cool-down on V4's car, the TS shadow elsewhere
{
  const ts = { aiAutopilot: false, vxMs: 0, lateralOffsetM: 60 };
  const v4 = {
    vxMs: 40,
    lateralOffsetM: 1,
    get aiAutopilot(): boolean {
      return ts.aiAutopilot;
    },
    set aiAutopilot(on: boolean) {
      ts.aiAutopilot = on;
    },
  };
  const cool = new CoolDown();
  const state = { finished: true, retired: false, roadHalfWidthM: 6 };
  for (let i = 0; i < 600; i++) cool.update(v4, state, 1 / 60);
  check("V4's car on the road at speed, the shadow parked off it: the cool-down drives", cool.mode === "drive", cool.mode);
  check("... and the autopilot it switches on is the TS car's", ts.aiAutopilot);
  v4.lateralOffsetM = 12;
  for (let i = 0; i < 300; i++) cool.update(v4, state, 1 / 60);
  check("V4's car 6 m past the edge for 5 s: the cool-down stops it", cool.mode === "stop", cool.mode);
  check("... and the TS car's autopilot is off", !ts.aiAutopilot);
  const cool2 = new CoolDown();
  const v4b = { ...v4, vxMs: 1, lateralOffsetM: 0, aiAutopilot: false };
  for (let i = 0; i < 420; i++) cool2.update(v4b, state, 1 / 60);
  check("V4's car crawling for 7 s: the cool-down stops it", cool2.mode === "stop", cool2.mode);
}

// 2. The page
{
  const page = readFileSync(new URL("./drive-session.ts", import.meta.url), "utf8");
  check(
    "the cool-down is given V4's car while V4 draws it",
    /const coolFromV4 = v4Reads\(\);\s*if \(coolFromV4\) \{\s*v4CoolCar\.vxMs = v4CarTel!\.speedMs;\s*v4CoolCar\.lateralOffsetM = v4OnLap\.lateralOffset;\s*\}\s*coolDown\.update\(\s*coolFromV4 \? v4CoolCar : physics,/.test(page) &&
      /roadHalfWidthM: \(coolFromV4 \? v4OnLap\.sample\.width : track\.getSampleAtDistance\(physics\.sMeters\)\.width\) \/ 2,/.test(page)
  );
  check("the cool-down's car switches the TS car's autopilot", /set aiAutopilot\(on: boolean\) \{\s*physics\.aiAutopilot = on;/.test(page));
  check(
    "the hill climb's run end judges V4's place and speed",
    /const s = v4Reads\(\) \? v4OnLap\.s : physics\.sMeters;\s*const pastFinish = s > p2p\.finishS && s <= p2p\.endS;\s*const speedMs = v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) : Math\.abs\(physics\.vxMs\);\s*runEnd\.stoppedS = pastFinish && speedMs < 1/.test(page)
  );
  check(
    "the rolling start's speeding judges V4's speed",
    /rollingSpeedWatch\.update\(\s*simDtS,\s*Boolean\(rfNow\),\s*(\/\/[^\n]*\n\s*)?v4Reads\(\) \? Math\.abs\(v4CarTel!\.speedMs\) \* 3\.6 : physics\.telemetry\.speedKmh,/.test(page)
  );
  check(
    "the TS car is never stepped beside V4's: it follows it",
    page.includes("const skipTsStep = v4Requested;") &&
      /if \(raceInWorker \|\| carStepped\) advanceSessionCar\(physics, v4Requested \? v4FollowPose : null, carDtS,/.test(page) &&
      !/physics\.step\(/.test(page)
  );
  check(
    "wheel FFB does not queue onto an unstepped worker command when skipTsStep is active",
    /if \(simHost && simHost\.remote && \(raceInWorker \|\| carStepped\) && !skipTsStep\)/.test(page) &&
      /!skipTsStep && simHost !== null && simHost\.lockstep && simHost\.droveLastFrame/.test(page)
  );
  check(
    "autopilot target speed check and steer source handle skipTsStep",
    /if \(!t\.aiAutopilot \|\| v4Reads\(\)\) t\.targetCornerSpeedKmh =/.test(page) &&
      page.includes("const steerSource = skipTsStep ? v4Steering.source : physics.steeringAssist.source;") &&
      page.includes("rebaseMouse(mouseSteering, steerSource,")
  );
  const bridgeSrc = readFileSync(new URL("./v4-visual-bridge.ts", import.meta.url), "utf8");
  check(
    "v4-visual-bridge overtakeLamp prefers live lowGrip over stale baseTel.lowGrip",
    /const lowGrip = liveLowGrip \?\? baseTel\.lowGrip;/.test(bridgeSrc) &&
      /lowGrip !== true/.test(bridgeSrc)
  );
}

{
  const steering = new V4SteeringSource();
  const frame = (input: Partial<ControlInputs>, dt = 0.016) => steering.update(input, dt, 30, 22, DEFAULT_STEERING_ASSIST.keyboard);
  const mouse = { value: -0.7, share: -0.8 as number | null };
  check("mouse at lock with a centred pad", frame({ analogSteer: mouse.value, padSteer: 0 }) === "direct");
  const source = frame({ analogSteer: mouse.value, kbSteer: 1, padSteer: 0 }, 0.2);
  rebaseMouse(mouse, source, 0.32);
  check("keyboard takes over and discards old pointer demand", source === "keyboard" && mouse.share === null && mouse.value === 0.32);
  check("key release hands back the rebased analog value", frame({ analogSteer: mouse.value, kbSteer: 0 }) === "direct");
  check("moved stick beats the mouse", frame({ analogSteer: 0.2, padSteer: -0.5 }) === "controller");
  check("centred pad and mouse retain the pad", frame({ analogSteer: 0, padSteer: 0 }) === "controller");
  check("keyboard beats a moved pad", frame({ analogSteer: 0, kbSteer: -1, padSteer: 0.2 }, 0.25) === "keyboard");
  check("returning key retains steering against a moved pad", frame({ padSteer: 0.4 }) === "keyboard");
  frame({ padSteer: 0, analogSteer: 0 }, 0.5);
  check("centred mouse and tiny stick motion preserve the keyboard", frame({ padSteer: 0.05, analogSteer: 0 }) === "keyboard");
  check("stick takes over once the key centres", frame({ padSteer: 0.06 }) === "controller");
  steering.reset();
  check("a new driver layer forgets the previous pad", frame({ padSteer: 0 }) === "direct");
  check("a centred rim beats both", frame({ steerRim: true, analogSteer: 0, kbSteer: 1, padSteer: 1 }) === "direct");
}

// Exercise the actual row button callbacks with MultiPageMfd's select-and-step contract.
for (const [label, expected] of [["ABS +", 1], ["ABS −", -1]] as const) {
  let row = 0;
  let selections = 0;
  const steps: number[] = [];
  const select = (index: number) => {
    row = index;
    selections++;
  };
  const tab = CarTab({
    t: {} as CarTelemetry,
    tuner: { tcLevel: 3, absLevel: 3 } as LiveTunerState,
    dials: [{ id: "tc", rare: false }, { id: "abs", rare: false }],
    row,
    preset: null,
    look: {} as MfdLook,
    text: { dials: { tc: { title: "TC" }, abs: { title: "ABS" } } } as MfdText,
    onRow: select,
    onStep(index, dir) {
      select(index);
      steps.push(dir);
    },
  });
  let stopped = false;
  function click(node: ReactNode): void {
    Children.forEach(node, (child) => {
      if (!isValidElement<{ children?: ReactNode; selected?: boolean; "aria-label"?: string; onClick?: (e: { stopPropagation(): void }) => void }>(child)) return;
      if (child.type === "button" && child.props["aria-label"] === label) {
        child.props.onClick?.({ stopPropagation() { stopped = true; } });
      } else if (typeof child.type === "function" && child.props.selected === false) {
        const props = child.props;
        const render = child.type as (input: typeof props) => ReactNode;
        click(render(props));
      } else {
        click(child.props.children);
      }
    });
  }
  click(tab as ReactNode);
  check(`${label} selects an unselected dial once and steps it once`, stopped && row === 1 && selections === 1 && steps.length === 1 && steps[0] === expected);
}

console.log(`\n${checks - failures}/${checks} passed`);
if (failures > 0) process.exit(1);
