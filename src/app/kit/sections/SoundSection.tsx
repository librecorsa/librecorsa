"use client";

import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Meter, Segmented, SettingRow, Slider, Stepper, Tabs, Toggle, uiSoundListening, useUiSoundSettings } from "@/components/ui";
import { focusOnHover, useFocusNav } from "@/components/menu/useFocusNav";
import {
  UI_SOUND_EVENTS,
  UI_SOUND_JOURNEY_IDS,
  UI_SOUND_JOURNEYS,
  UI_SOUND_SET_IDS,
  UI_SOUND_SETS,
  UI_SOUND_WHEN,
  playUiSequence,
  playUiSound,
  setUiSoundSettings,
  uiSoundDebug,
  unlockUiSound,
  type UiSoundEvent,
  type UiSoundSetId,
} from "@/lib/audio/ui-sound";

/*
 * The interface sound, to judge by ear (docs/DESIGN.md §12). The whole kit page sounds through <UiSound /> once it is
 * on; this section adds the switches, a board that plays each cue on its own, three menu journeys, and the places where
 * the rate limits and the value-following ticks can be heard. The sample sets' files load the first time the sound is on.
 */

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

const SET_OPTIONS = UI_SOUND_SET_IDS.map((id) => ({ id, label: UI_SOUND_SETS[id].label }));

/** A position on a range for the cues that follow a value */
const BOARD_VALUE: Partial<Record<UiSoundEvent, number>> = { tick: 0.5, holdProgress: 0.5 };

const ROWS = Array.from({ length: 32 }, (_, i) => `Row ${String(i + 1).padStart(2, "0")}`);
const TABS = ["Car", "Setup", "Tyres", "Fuel", "Strategy"].map((label) => ({ id: label.toLowerCase(), label }));
const HOLD_MS = 1200;

type Debug = ReturnType<typeof uiSoundDebug> & { listening: boolean };

const readDebug = (): Debug => ({ ...uiSoundDebug(), listening: uiSoundListening() });

/** The engine's state, read four times a second while the sound is on (nothing runs while it is off) */
function useDebug(on: boolean): Debug | null {
  const [d, setD] = useState<Debug | null>(null);
  useEffect(() => {
    window.__lcUiSound = { debug: readDebug, play: playUiSound };
    return () => {
      delete window.__lcUiSound;
    };
  }, []);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setD(readDebug()), 250);
    return () => clearInterval(id);
  }, [on]);
  return on ? d : null;
}

function DebugLine({ d }: { d: Debug | null }) {
  const items: [string, React.ReactNode][] = d
    ? [
        ["Audio", d.context],
        ["Files", d.bank === "none" ? "none" : `${d.bank}, ${d.bankFiles} (${Math.round(d.bankBytes / 1024)} KB)`],
        ["Listening", d.listening ? "yes" : "no"],
        ["Voices", d.voices],
        ["Nodes", d.nodes],
        ["Played", d.played],
        ["Rate-limited", d.limited],
        ["Faded early", d.stolen],
        ["Most at once", d.peakVoices],
        ["Last", d.recent.slice(-4).join(", ") || "none"],
      ]
    : [
        ["Audio", "none"],
        ["Files", "none"],
        ["Listening", "no"],
      ];
  return (
    <dl className="m-0 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
      {items.map(([k, v]) => (
        <div key={k} className="flex items-baseline gap-1.5">
          <dt className="lc-hint">{k}</dt>
          <dd className="lc-mono m-0 text-lc-chalk">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A long list to hold an arrow (or a pad direction) through: the cursor's sound thins out rather than piling up */
function HoldList() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  useFocusNav(rootRef, { enabled: active, autoFocus: false });
  return (
    <div
      ref={rootRef}
      className="flex max-h-72 flex-col gap-1 overflow-y-auto rounded-lc-tile border border-white/9 p-1.5"
      onFocusCapture={() => setActive(true)}
      onBlurCapture={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!to || !rootRef.current?.contains(to)) setActive(false);
      }}
    >
      {ROWS.map((r) => (
        <button
          key={r}
          type="button"
          onClick={() => setPicked(r)}
          onPointerEnter={focusOnHover}
          aria-pressed={picked === r}
          className="lc-row-label flex h-9 shrink-0 items-center justify-between rounded-lc-row px-3 text-start text-lc-slate outline-none transition-colors duration-lc-fast hover:text-lc-chalk focus-visible:bg-lc-volt/14 focus-visible:text-lc-chalk aria-pressed:text-lc-volt"
        >
          <span>{r}</span>
          {picked === r ? <span className="lc-hint text-[12px]">chosen</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Hold to confirm: a rising step each quarter, then the done chime */
function HoldDemo() {
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);
  const raf = useRef<number | null>(null);
  const t0 = useRef(0);
  const step = useRef(0);

  const stop = () => {
    if (raf.current === null) return;
    cancelAnimationFrame(raf.current);
    raf.current = null;
    setProgress(0);
  };
  const begin = () => {
    if (raf.current !== null) return;
    setDone(false);
    t0.current = performance.now();
    step.current = 0;
    playUiSound("holdProgress", { value: 0, force: true });
    const loop = () => {
      const p = Math.min(1, (performance.now() - t0.current) / HOLD_MS);
      setProgress(p);
      const s = Math.floor(p * 4);
      if (s > step.current && s < 4) {
        step.current = s;
        playUiSound("holdProgress", { value: s / 4, force: true });
      }
      if (p >= 1) {
        raf.current = null;
        setDone(true);
        playUiSound("holdDone");
        return;
      }
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
  };
  useEffect(() => () => stop(), []);

  return (
    <div className="flex flex-col gap-3">
      <div data-sound="none" className="flex flex-wrap items-center gap-3">
        <Button
          variant="danger"
          onPointerDown={(e) => {
            if (e.button === 0) begin();
          }}
          onPointerUp={stop}
          onPointerLeave={stop}
          onPointerCancel={stop}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
              e.preventDefault();
              begin();
            }
          }}
          onKeyUp={(e) => {
            if (e.key === "Enter" || e.key === " ") stop();
          }}
          onBlur={stop}
        >
          Hold to reset all
        </Button>
        <span className="lc-hint text-[13px]" aria-live="polite">
          {done ? "Reset (nothing was changed)" : "Hold the button, or Enter, for a second"}
        </span>
      </div>
      <Meter label="Held" value={done ? 1 : progress} detail={`${Math.round((done ? 1 : progress) * 100)}%`} />
    </div>
  );
}

export function SoundSection() {
  const s = useUiSoundSettings();
  const debug = useDebug(s.enabled);
  const [wing, setWing] = useState(4);
  const [laps, setLaps] = useState(6);
  const [tab, setTab] = useState("car");
  const [assist, setAssist] = useState(true);

  const enable = (on: boolean) => {
    setUiSoundSettings({ enabled: on });
    if (on) {
      // The press that turns it on is the gesture the browser wants; the switch's own sound says it worked
      unlockUiSound();
      playUiSound("toggleOn", { force: true });
    }
  };

  return (
    <div className="flex flex-col gap-14">
      <Group
        title="Sound"
        caption="The menus' interface sound, quiet under the music. Three sets of short recorded-sounding files, rendered with Earshot from public-domain recordings, and a fallback made in the browser. Turn it on, then use anything on this page: every control makes its sound through one listener, and none plays while driving. Only the chosen set's files load, the first time the sound is on."
      >
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title="Interface sound" bodyClassName="gap-1">
            <div data-sound="none">
              <SettingRow label="Interface sound" hint={s.enabled ? "On: every control on this page sounds" : "Off: nothing is created until you turn it on"}>
                <Toggle checked={s.enabled} onChange={enable} />
              </SettingRow>
            </div>
            <SettingRow label="Sound set" hint={UI_SOUND_SETS[s.set].description} hintLive="polite">
              <Segmented options={SET_OPTIONS} value={s.set} onChange={(set: UiSoundSetId) => setUiSoundSettings({ set })} />
            </SettingRow>
            <SettingRow label="Interface volume" hint="Under the game's master volume">
              <Slider value={Math.round(s.volume * 100)} onChange={(v) => setUiSoundSettings({ volume: v / 100 })} min={0} max={100} step={5} unit=" %" defaultValue={60} />
            </SettingRow>
            <SettingRow label="Mouse moves the cursor" hint="A quieter move sound when the cursor follows the mouse">
              <Toggle checked={s.hover} onChange={(hover) => setUiSoundSettings({ hover })} />
            </SettingRow>
            <div className="border-t border-lc-line pt-3">
              <DebugLine d={debug} />
            </div>
          </Card>
          <Card title="The sets" bodyClassName="gap-3">
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {UI_SOUND_SET_IDS.map((id) => (
                <li key={id} className="flex flex-col gap-0.5">
                  <span className={id === s.set ? "lc-row-label text-lc-volt" : "lc-row-label text-lc-chalk"}>
                    {UI_SOUND_SETS[id].label}
                    {id === s.set ? " (playing)" : ""}
                  </span>
                  <span className="lc-hint text-[13px]">{UI_SOUND_SETS[id].description}</span>
                  <span className="lc-mono text-[12px] text-lc-slate">{UI_SOUND_SETS[id].detail}</span>
                </li>
              ))}
            </ul>
            <ul data-sound="none" className="m-0 flex list-none flex-col gap-2.5 border-t border-lc-line p-0 pt-3">
              {UI_SOUND_JOURNEY_IDS.map((id, i) => (
                <li key={id} className="flex flex-wrap items-center gap-3">
                  <Button variant={i === 0 ? "primary" : "secondary"} size="md" disabled={!s.enabled} onClick={() => playUiSequence(UI_SOUND_JOURNEYS[id].steps)}>
                    {UI_SOUND_JOURNEYS[id].label}
                  </Button>
                  <span className="lc-hint min-w-0 flex-1 text-[13px]">{UI_SOUND_JOURNEYS[id].hint}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </Group>

      <Group title="Every cue" caption="Each button plays one cue in the chosen set, with no rate limit, and says when the menus play it.">
        <div data-sound="none" className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {UI_SOUND_EVENTS.map((ev) => (
            <button
              key={ev}
              type="button"
              disabled={!s.enabled}
              onClick={() => playUiSound(ev, { force: true, value: BOARD_VALUE[ev] })}
              className="flex min-h-18 flex-col items-start gap-1 rounded-lc-tile border border-white/9 bg-lc-carbon/82 px-3.5 py-2.5 text-start inset-shadow-lc-edge transition-colors duration-lc-fast hover:border-white/20 focus-visible:border-lc-volt focus-visible:outline-none disabled:opacity-50"
            >
              <span className="lc-mono text-[14px] text-lc-chalk">{ev}</span>
              <span className="lc-hint text-[12px] leading-snug">{UI_SOUND_WHEN[ev]}</span>
            </button>
          ))}
        </div>
      </Group>

      <Group
        title="In use"
        caption="Real controls, heard through the page's one listener. Hold an arrow key in the list (or a pad direction): the move sound thins out and never piles up. Drag the slider or step the stepper: the tick climbs with the value."
      >
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="Hold a direction" description="Click a row, then hold up or down" bodyClassName="gap-3">
            <HoldList />
          </Card>
          <Card title="Values" bodyClassName="gap-1">
            <SettingRow label="Rear wing" hint="Each step a note higher">
              <Slider value={wing} onChange={setWing} min={0} max={10} format={(v) => `${v}`} />
            </SettingRow>
            <SettingRow label="Race laps" hint="At the ends the buttons refuse">
              <Stepper value={laps} onChange={setLaps} min={1} max={12} />
            </SettingRow>
            <SettingRow label="Traction control" hint="On rises, off falls">
              <Toggle checked={assist} onChange={setAssist} />
            </SettingRow>
            <div className="pt-3">
              <Tabs aria-label="Garage pages" tabs={TABS} value={tab} onChange={setTab} size="sm" navZone="sound-tabs" />
            </div>
          </Card>
          <Card title="Actions" bodyClassName="gap-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="primary" data-sound="start">
                Drive
              </Button>
              <Button>Garage</Button>
              <Button variant="primary" disabledReason="Pick a car first">
                Start race
              </Button>
            </div>
            <HoldDemo />
          </Card>
        </div>
      </Group>
    </div>
  );
}
