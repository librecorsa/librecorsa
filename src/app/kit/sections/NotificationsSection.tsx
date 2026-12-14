"use client";

import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  Button,
  ConfirmDialog,
  HoldToConfirm,
  NotificationCentre,
  NotificationSlot,
  ProgressBar,
  ProgressRing,
  PromptPill,
  Segmented,
  Toggle,
  Z,
  clearOnceSeen,
  cx,
  notifications,
  notify,
  onceSeen,
  type HoldFeedback,
  type NotificationInput,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { useInputMode } from "@/components/menu/input-mode";

const CARD = "rounded-lc-card border border-white/9 bg-lc-carbon/82 p-4.5";

function CardHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="lc-h3">{title}</h3>
      {children ? <p className="lc-hint">{children}</p> : null}
    </div>
  );
}

function Row({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** An attribute on <html>, read live (another section may change it too) */
function useHtmlAttr(name: string): [string | null, (v: string | null) => void] {
  const value = useSyncExternalStore(
    (fn) => {
      const mo = new MutationObserver(fn);
      mo.observe(document.documentElement, { attributes: true, attributeFilter: [name] });
      return () => mo.disconnect();
    },
    () => document.documentElement.getAttribute(name),
    () => null,
  );
  const set = (v: string | null) => {
    if (v === null) document.documentElement.removeAttribute(name);
    else document.documentElement.setAttribute(name, v);
  };
  return [value, set];
}

/* ---- What fires ------------------------------------------------------------------------------------------------- */

const TONES: { label: string; input: NotificationInput }[] = [
  { label: "Info", input: { tone: "info", title: "Rain expected in about 8 minutes", icon: <Icon name="info" size="md" /> } },
  { label: "Success", input: { tone: "success", title: "Setup saved" } },
  { label: "Caution", input: { tone: "caution", title: "Tyres are cold. Take it easy for a lap." } },
  {
    label: "Danger",
    input: { tone: "danger", title: "I lost the connection to the race server", detail: "I'm trying again in 5 seconds. Your lap so far is kept." },
  },
  { label: "Neutral", input: { tone: "neutral", title: "Camera: cockpit", icon: <Icon name="camera" size="md" /> } },
];

const LAPS = ["Lap 4: 1:47.214", "Personal best in sector 2", "Fuel for 6 more laps", "Pit lane open", "Track at 41 °C and rising"];

const PROMPTS: NotificationInput[] = [
  {
    slot: "bottom",
    icon: <Icon name="controller" size="md" />,
    title: "Pair your DualSense for trigger feedback and lights",
    actions: [{ label: "Pair", onPress: () => notify({ tone: "success", title: "DualSense paired" }) }],
  },
  {
    slot: "bottom",
    icon: <Icon name="graphics" size="md" />,
    title: "I found three screens. Set up a wider view?",
    actions: [{ label: "Set up", onPress: () => notify({ tone: "info", title: "Three-screen setup opened" }) }],
  },
  {
    slot: "bottom",
    icon: <Icon name="wheel" size="md" />,
    title: "Force feedback works best in Chrome or Edge",
    actions: [{ label: "Got it", onPress: () => {} }],
    dismissible: false,
  },
];

/* ---- Demos ------------------------------------------------------------------------------------------------------ */

function TonesDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Status toasts">
        Top centre, one line where it fits. Each tone has its own icon and hairline, never colour alone, and its own
        time: success 3 s, info 4 s, caution 6 s, danger 8 s, longer for long words.
      </CardHead>
      <Row>
        {TONES.map((t) => (
          <Button key={t.label} size="sm" onClick={() => notify(t.input)}>
            {t.label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => notify({ title: "Practice paused. I'll keep this here until you close it.", duration: null })}>
          Stays until closed
        </Button>
      </Row>
    </div>
  );
}

function ProgressToastDemo() {
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);
  const download = () => {
    const id = notify({
      id: "kit-download-spa",
      tone: "info",
      icon: <Icon name="downloading" size="md" />,
      title: "Downloading Spa-Francorchamps",
      detail: "0 MB of 212 MB",
      progress: 0,
      duration: null,
      dismissible: true,
    });
    if (!id) return;
    let p = 0;
    const step = () => {
      // Uneven steps and an occasional long wait, as a real download has: the bar creeps on meanwhile
      p = Math.min(1, p + 0.03 + Math.random() * 0.12);
      if (p >= 1) {
        notifications.update(id, { tone: "success", icon: undefined, title: "Spa-Francorchamps is ready", detail: "212 MB", progress: 1, duration: 3000 });
        return;
      }
      notifications.update(id, { progress: p, detail: `${Math.round(212 * p)} MB of 212 MB` });
      timers.current.push(window.setTimeout(step, Math.random() < 0.2 ? 2600 : 450 + Math.random() * 500));
    };
    timers.current.push(window.setTimeout(step, 700));
  };
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="With progress">
        A download updates the same toast in place. It is read out when it starts and when its title changes, never on
        each step; the bar creeps on between steps and never runs back.
      </CardHead>
      <Row>
        <Button size="sm" onClick={download}>
          Download a circuit
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const id = notify({ tone: "neutral", title: "Preparing the car", progress: "indeterminate", duration: null });
            if (id) timers.current.push(window.setTimeout(() => notifications.update(id, { title: "Car ready", tone: "success", progress: 1, duration: 2500 }), 3500));
          }}
        >
          No measure yet
        </Button>
      </Row>
    </div>
  );
}

function ActionDemo() {
  const fire = () =>
    notify({
      key: "kit-graphics-reduced",
      tone: "caution",
      icon: <Icon name="graphics" size="md" />,
      title: "Graphics reduced to hold frame rate",
      detail: "The frame rate fell below 45 fps, so I lowered shadows and reflections.",
      actions: [
        { label: "Cap to 30 fps", onPress: () => notify({ tone: "success", title: "Frame rate capped at 30 fps" }) },
        { label: "Keep it", onPress: () => {} },
      ],
    });
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="With an action">
        Up to two actions; it stays at least 8 s and holds while the pointer or the cursor is on it. With a keyboard,
        Alt + N moves the cursor to it (a pad: View); Esc or B dismisses it and gives the cursor back.
      </CardHead>
      <Row>
        <Button size="sm" onClick={fire}>
          Graphics reduced
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            notify({
              tone: "info",
              icon: <Icon name="restart" size="md" />,
              title: "Your last setup was restored",
              actions: [{ label: "Undo", onPress: () => notify({ title: "Setup put back" }) }],
            })
          }
        >
          One action
        </Button>
      </Row>
    </div>
  );
}

function DedupeDemo() {
  const [dropped, setDropped] = useState(0);
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="The same message again">
        Fired again while it shows, a message with the same key counts up and starts its time again instead of stacking.
        With a cooldown, once it has gone it stays away for a while.
      </CardHead>
      <Row>
        <Button size="sm" onClick={() => notify({ key: "kit-low-fps", tone: "caution", icon: <Icon name="graphics" size="md" />, title: "Low frame rate" })}>
          Low frame rate
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const id = notify({ key: "kit-low-fps-cool", tone: "caution", title: "Low frame rate (10 s cooldown)", duration: 2500, cooldownMs: 10000 });
            if (!id) setDropped((n) => n + 1);
          }}
        >
          With a cooldown
        </Button>
        <span className="lc-hint" aria-live="off">
          Dropped while cooling down: {dropped}
        </span>
      </Row>
    </div>
  );
}

function StackDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Stack and priority">
        Three at most: the older ones fold behind the newest and open out under the pointer or the cursor. A fourth
        waits until the oldest has been seen for 1.5 s. Urgent takes a place at once; low waits and is dropped after
        10 s.
      </CardHead>
      <Row>
        <Button size="sm" onClick={() => LAPS.forEach((title) => notify({ title, tone: "neutral" }))}>
          Fire five
        </Button>
        <Button size="sm" variant="danger" onClick={() => notify({ priority: "urgent", tone: "danger", title: "Red flag. Return to the pits slowly." })}>
          Urgent
        </Button>
        <Button size="sm" variant="ghost" onClick={() => notify({ priority: "low", title: "Tip: V changes the camera" })}>
          Low priority
        </Button>
      </Row>
    </div>
  );
}

function PromptsDemo() {
  const [seen, setSeen] = useState(false);
  useEffect(() => setSeen(onceSeen("kit.once-demo")), []);
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Prompts">
        Bottom centre, one at a time, the rest queue in order. An urgent prompt jumps the queue; the one it displaced
        comes back first. A hint shows the key for the input in use.
      </CardHead>
      <Row>
        <Button size="sm" onClick={() => PROMPTS.slice(0, 2).forEach((p) => notify(p))}>
          Two at once
        </Button>
        <Button size="sm" variant="ghost" onClick={() => PROMPTS.forEach((p) => notify(p))}>
          Fill the queue
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() =>
            notify({
              slot: "bottom",
              priority: "urgent",
              tone: "danger",
              title: "Your wheel disconnected",
              actions: [{ label: "Reconnect", onPress: () => notify({ tone: "success", title: "Wheel connected" }) }],
            })
          }
        >
          Urgent prompt
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            notify({
              slot: "bottom",
              icon: <Icon name="settings" size="md" />,
              title: "Adjust your seat",
              hint: { keys: "C", pad: "y", label: "Hold" },
              driving: true,
              duration: 12000,
            })
          }
        >
          Hint with a key
        </Button>
      </Row>
      <Row>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const id = notify({ ...PROMPTS[2], once: "kit.once-demo", onDismiss: () => setSeen(onceSeen("kit.once-demo")) });
            if (!id) setSeen(true);
          }}
        >
          Shown once
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            // Marked as it shows: parked by Driving meanwhile, it comes back after the drive
            notify({
              slot: "bottom",
              icon: <Icon name="settings" size="md" />,
              title: "Hold C to adjust your seat. I'll only say this once.",
              once: { key: "kit.once-shown-demo", when: "shown" },
            })
          }
        >
          Shown once, as it shows
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            clearOnceSeen("kit.once-demo");
            clearOnceSeen("kit.once-shown-demo");
            setSeen(false);
          }}
        >
          Forget it
        </Button>
        <span className="lc-hint">{seen ? "Seen on this device: it won't show again" : "Not seen yet on this device"}</span>
      </Row>
    </div>
  );
}

function HostSlotDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="A screen's own slot">
        A screen with a place of its own (Settings keeps its messages above its sticky foot) draws a slot inside its
        container. No portal, and it takes the screen's zoom.
      </CardHead>
      <div className="relative flex h-56 flex-col overflow-hidden rounded-lc-tile border border-white/8 bg-lc-void/70">
        <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-4">
          <span className="lc-row-label">Graphics</span>
          <p className="lc-hint">Shadows, reflections and the frame rate cap live here.</p>
          <Row>
            <Button size="sm" onClick={() => notify({ slot: "kit-settings", tone: "info", title: "Advanced settings are on the desktop version" })}>
              Not available here
            </Button>
            <Button size="sm" variant="ghost" onClick={() => notify({ slot: "kit-settings", tone: "success", title: "Graphics settings saved", duration: 2600 })}>
              Saved
            </Button>
          </Row>
        </div>
        <div className="pointer-events-none sticky bottom-0 h-0">
          <NotificationSlot slot="kit-settings" edge="bottom" max={2} className="absolute inset-x-0 bottom-3 px-3" />
        </div>
      </div>
    </div>
  );
}

function HoldDemo() {
  const [log, setLog] = useState<string>("Nothing yet");
  const feedback = (name: string) => (e: HoldFeedback) => setLog(`${name}: ${e}`);
  // The lobby closes when the race starts: a hold on Leave under way then drains, it never fires late
  const [lobby, setLobby] = useState<"open" | "starting" | "racing">("open");
  const startTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(startTimer.current), []);
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="HoldToConfirm">
        Hold with the pointer, a finger, Enter or Space, or a pad&apos;s A. Let go early and it drains back. A short tap
        arms it instead: a second press within 4 s confirms, for anyone who cannot hold.
      </CardHead>
      <Row>
        <HoldToConfirm onConfirm={() => notify({ tone: "success", title: "Every setting is back to its default" })} onFeedback={feedback("Reset")}>
          Reset all settings
        </HoldToConfirm>
        <HoldToConfirm variant="secondary" holdMs={900} icon={<Icon name="leave" />} onConfirm={() => notify({ title: "You left the race" })} onFeedback={feedback("Leave")}>
          Leave the race
        </HoldToConfirm>
      </Row>
      <Row>
        <HoldToConfirm size="sm" appearance="ring" onConfirm={() => notify({ title: "Lap deleted" })} onFeedback={feedback("Delete")}>
          Delete lap
        </HoldToConfirm>
        <HoldToConfirm size="sm" variant="secondary" appearance="ring" holdMs={1600} onConfirm={() => notify({ title: "Career restarted" })} onFeedback={feedback("Restart")}>
          Restart career
        </HoldToConfirm>
        <HoldToConfirm size="sm" disabled onConfirm={() => {}}>
          Unavailable
        </HoldToConfirm>
      </Row>
      <Row>
        <HoldToConfirm
          size="sm"
          variant="secondary"
          holdMs={2400}
          disabled={lobby === "racing"}
          onConfirm={() => notify({ title: "You left the lobby" })}
          onFeedback={feedback("Lobby")}
        >
          Leave the lobby
        </HoldToConfirm>
        {lobby === "racing" ? (
          <Button size="sm" variant="ghost" onClick={() => setLobby("open")}>
            Back to the lobby
          </Button>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            disabled={lobby === "starting"}
            onClick={() => {
              setLobby("starting");
              startTimer.current = window.setTimeout(() => setLobby("racing"), 1500);
            }}
          >
            {lobby === "starting" ? "Race starting" : "Start the race in 1.5 s"}
          </Button>
        )}
        <span className="lc-hint">Start the race, then hold Leave: it drains when the race starts.</span>
      </Row>
      <p className="lc-hint">Last feedback: {log}</p>
    </div>
  );
}

function ProgressDemo() {
  const [value, setValue] = useState(0.2);
  const [task, setTask] = useState(1);
  const step = (d: number) => setValue((v) => Math.max(0, Math.min(1, v + d)));
  // A slow download: a fifth of a percent every half second, for half a minute (the bar creeps between reports, never far)
  const streaming = useRef(0);
  useEffect(() => () => window.clearInterval(streaming.current), []);
  const stream = () => {
    window.clearInterval(streaming.current);
    let n = 0;
    streaming.current = window.setInterval(() => {
      setValue((v) => Math.min(1, v + 0.002));
      if (++n >= 60) window.clearInterval(streaming.current);
    }, 500);
  };
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Progress">
        Bar and ring, on transform only. A new value eases there from wherever the drawing is; it never runs back while
        it is the same task (a new task starts afresh). Reduced motion jumps to each value.
      </CardHead>
      <Row>
        <Button size="sm" onClick={() => step(0.1)}>
          +10 %
        </Button>
        <Button size="sm" onClick={() => step(0.35)}>
          +35 %
        </Button>
        <Button size="sm" variant="ghost" onClick={stream}>
          Slow download
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setValue(1)}>
          Done
        </Button>
        <Button size="sm" variant="ghost" onClick={() => step(-0.3)}>
          Report less
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setTask((t) => t + 1);
            setValue(0);
          }}
        >
          New task
        </Button>
        <span className="lc-hint">Reported {Math.round(value * 100)} %</span>
      </Row>
      <div key={task} className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-center">
        <div className="flex flex-col gap-3">
          <ProgressBar value={value} label="Downloading Monza" tone="info" />
          <ProgressBar value={value} label="Compiling shaders" tone={value >= 1 ? "good" : "neutral"} size="sm" />
          <ProgressBar value="indeterminate" label="Looking for a race" tone="info" />
        </div>
        <div className="flex items-center gap-4">
          <ProgressRing value={value} label="Downloading Monza" size="sm" tone="info" />
          <ProgressRing value={value} label="Downloading Monza" size="md" tone="info" />
          <ProgressRing value={value} label="Downloading Monza" size="lg" tone={value >= 1 ? "good" : "info"} />
          <ProgressRing value="indeterminate" label="Looking for a race" size="md" />
        </div>
      </div>
    </div>
  );
}

function PillDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="PromptPill">
        The one shape for a prompt or an input hint. The key cap follows the input in use: a keyboard shows the key, a
        pad its button, a touch screen nothing.
      </CardHead>
      <div className="flex flex-col items-center gap-3 rounded-lc-tile bg-lc-void/60 px-3 py-5">
        <PromptPill icon={<Icon name="settings" size="md" />} hint={{ keys: "C", pad: "y", label: "Hold" }} onDismiss={() => {}}>
          Adjust your seat
        </PromptPill>
        <PromptPill
          icon={<Icon name="controller" size="md" />}
          actions={[{ label: "Pair", onPress: () => {} }]}
          onDismiss={() => {}}
        >
          Pair your DualSense for trigger feedback and lights
        </PromptPill>
        <PromptPill compact icon={<Icon name="settings" size="md" />} hint={{ keys: "C", pad: "y", label: "Hold" }}>
          Adjust your seat
        </PromptPill>
      </div>
    </div>
  );
}

/** A screen open over the game: the centre is told its tier (`over`), so messages rise above it */
function ScreenOverDemo({ onOpen }: { onOpen: () => void }) {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Over an open screen">
        Messages sit one step over the screen the player is looking at (the host passes its tier as `over`) and under
        dialogs. Open a stand-in for Settings and fire from inside it; turn the tier off to see what goes wrong without
        it: the message is drawn under the screen while its time runs.
      </CardHead>
      <Row>
        <Button size="sm" onClick={onOpen}>
          Open a menu
        </Button>
      </Row>
    </div>
  );
}

/** The stand-in screen: on the menu tier, like Settings */
function FakeMenu({ tell, onTell, onClose }: { tell: boolean; onTell: (v: boolean) => void; onClose: () => void }) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    // Esc closes it, after a message or the dialog holding the cursor has taken its own Esc
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !asking) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, asking]);
  return createPortal(
    <div className={cx("lc-scrim-menu fixed inset-0 flex items-center justify-center p-6", Z.menu)}>
      {/* Modal, as the real Settings and career screens say they are: the centre tells it from a dialog by its tier */}
      <div role="dialog" aria-modal="true" aria-label="Settings (a stand-in)" className="flex w-full max-w-xl flex-col gap-4 rounded-lc-sheet border border-white/10 bg-lc-carbon p-6 shadow-lc-pop">
        <h3 className="lc-h2 text-lc-chalk">Settings</h3>
        <p className="lc-hint">A stand-in for a screen on the menu tier. Fire a message from here.</p>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Tell the centre (over)</span>
          <Toggle checked={tell} onChange={onTell} aria-label="Tell the centre the screen's tier" />
        </div>
        <Row>
          <Button size="sm" onClick={() => notify({ tone: "success", title: "Setup saved" })}>
            Toast
          </Button>
          <Button size="sm" onClick={() => notify({ ...PROMPTS[0], id: "kit-over-prompt" })}>
            Prompt
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setAsking(true);
              // A message that lands while a dialog is open stays under it
              window.setTimeout(() => notify({ tone: "info", title: "Rain expected in about 8 minutes" }), 300);
            }}
          >
            Reset
          </Button>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </Row>
      </div>
      <ConfirmDialog
        open={asking}
        title="Reset this page?"
        confirmLabel="Reset"
        tone="danger"
        onConfirm={() => setAsking(false)}
        onCancel={() => setAsking(false)}
      >
        Every setting on this page goes back to its default. Dialogs stay over messages.
      </ConfirmDialog>
    </div>,
    document.body,
  );
}

/* ---- The section ------------------------------------------------------------------------------------------------ */

export function NotificationsSection() {
  useInputMode();
  const [driving, setDriving] = useState(false);
  const [covered, setCovered] = useState(false);
  const [motion, setMotion] = useHtmlAttr("data-motion");
  const [dir, setDir] = useHtmlAttr("dir");
  const [scale, setScale] = useState("1");
  const [menuOpen, setMenuOpen] = useState(false);
  const [tellCentre, setTellCentre] = useState(true);
  // The top slot sits under the kit's sticky header, as a screen with a header passes its height
  const [headerPx, setHeaderPx] = useState(76);
  useEffect(() => {
    const header = document.querySelector("header");
    if (!header) return;
    const ro = new ResizeObserver(() => setHeaderPx(Math.round(header.getBoundingClientRect().height)));
    ro.observe(header);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const html = document.documentElement;
    if (scale === "1") html.style.removeProperty("--lc-ui-scale");
    else html.style.setProperty("--lc-ui-scale", scale);
    return () => {
      html.style.removeProperty("--lc-ui-scale");
    };
  }, [scale]);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="kit-notifications">
      <div className="flex flex-col gap-2">
        <h2 id="kit-notifications" className="lc-h2 text-lc-chalk">
          Notifications and prompts
        </h2>
        <p className="lc-hint max-w-2xl">
          One centre for status toasts (top), one-time prompts (bottom) and a screen&apos;s own slot, with priority,
          dedupe and timers that hold while you read. Plus HoldToConfirm and Progress. docs/DESIGN.md, Notifications and
          prompts.
        </p>
      </div>
      <div className={cx(CARD, "flex flex-wrap items-center gap-x-6 gap-y-3")}>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Driving</span>
          <Toggle checked={driving} onChange={setDriving} aria-label="Driving" />
        </div>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Covered</span>
          <Toggle checked={covered} onChange={setCovered} aria-label="Covered by a loading screen" />
        </div>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Motion</span>
          <Segmented
            aria-label="Motion"
            size="sm"
            options={[
              { id: "device", label: "As the device" },
              { id: "reduce", label: "Reduced" },
              { id: "off", label: "None (iOS)" },
            ]}
            value={motion === "reduce" || motion === "off" ? motion : "device"}
            onChange={(v) => setMotion(v === "device" ? null : v)}
          />
        </div>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Direction</span>
          <Segmented
            aria-label="Direction"
            size="sm"
            options={[
              { id: "ltr", label: "Left to right" },
              { id: "rtl", label: "Right to left" },
            ]}
            value={dir === "rtl" ? "rtl" : "ltr"}
            onChange={(v) => setDir(v === "rtl" ? "rtl" : "ltr")}
          />
        </div>
        <div className="flex items-center gap-3">
          <span className="lc-row-label">Interface size</span>
          <Segmented
            aria-label="Interface size"
            size="sm"
            options={[
              { id: "1", label: "100 %" },
              { id: "1.25", label: "125 %" },
              { id: "1.5", label: "150 %" },
            ]}
            value={scale}
            onChange={setScale}
          />
        </div>
        <Button size="sm" variant="ghost" icon={<Icon name="close" />} onClick={() => notifications.dismissAll()}>
          Clear all
        </Button>
      </div>
      {driving ? (
        <p className="lc-hint rounded-lc-row bg-lc-titanium/60 px-3 py-2">
          Driving: messages are compact, top centre only, two at most, with no buttons. Prompts and low-priority messages
          wait until the drive is paused; a hint marked for driving moves to the top.
        </p>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        <TonesDemo />
        <ProgressToastDemo />
        <ActionDemo />
        <DedupeDemo />
        <StackDemo />
        <PromptsDemo />
        <HostSlotDemo />
        <PillDemo />
        <ScreenOverDemo onOpen={() => setMenuOpen(true)} />
        <HoldDemo />
        <ProgressDemo />
      </div>
      {menuOpen ? <FakeMenu tell={tellCentre} onTell={setTellCentre} onClose={() => setMenuOpen(false)} /> : null}
      {/* The kit's menus own the pad unless it plays at driving, so View may jump to a message */}
      <NotificationCentre
        quiet={driving}
        covered={covered}
        over={menuOpen && tellCentre ? "menu" : null}
        padJump={!driving}
        topOffset={`${menuOpen ? 16 : headerPx + 12}px`}
      />
    </section>
  );
}
