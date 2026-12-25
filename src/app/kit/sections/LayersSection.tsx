"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import {
  Button,
  ConfirmDialog,
  IconButton,
  InfoTip,
  Modal,
  Popover,
  Presence,
  ScreenTransition,
  Segmented,
  Select,
  Tabs,
  TextField,
  Toggle,
  cx,
  type FloatingAlign,
  type FloatingSide,
  type TransitionDirection,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { useInputMode } from "@/components/menu/input-mode";
import { centreFrame, setUiFrame, UI_FRAME_ID } from "@/lib/display/ui-frame";

const CARD = "rounded-lc-card border border-white/9 bg-lc-carbon/82 p-4.5";

function Caption({ children }: { children: React.ReactNode }) {
  return <p className="lc-hint">{children}</p>;
}

function CardHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="lc-h3">{title}</h3>
      {children ? <Caption>{children}</Caption> : null}
    </div>
  );
}

type MotionChoice = "device" | "reduce" | "off";

/** The page's motion: as the device asks, or forced to reduced or none (as on iOS) through <html data-motion> */
function useMotionChoice(): [MotionChoice, (m: MotionChoice) => void] {
  const [choice, setChoice] = useState<MotionChoice>("device");
  useEffect(() => {
    const html = document.documentElement;
    if (choice === "device") delete html.dataset.motion;
    else html.dataset.motion = choice;
    return () => {
      delete html.dataset.motion;
    };
  }, [choice]);
  return [choice, setChoice];
}

/* ---------------------------------------------------------------------------------------------------------------- */

function PresenceDemo() {
  const [open, setOpen] = useState(true);
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Presence">
        Keeps a part mounted through its exit, with its state on data-state. Close and reopen at once turns it back from
        where it is, with no flicker.
      </CardHead>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "Open"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            window.setTimeout(() => setOpen(true), 60);
          }}
        >
          Close and reopen at once
        </Button>
      </div>
      <div className="h-24">
        <Presence open={open}>
          {(state) => (
            <div
              data-state={state}
              className="lc-motion-dialog flex h-full items-center justify-between gap-3 rounded-lc-tile border border-white/10 bg-lc-titanium px-4"
            >
              <span className="lc-row-label">Pit board</span>
              <span className="lc-data text-lc-fog">data-state: {state}</span>
            </div>
          )}
        </Presence>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

const LAPS = [
  { id: "l1", name: "Lap 4, 1:42.318", note: "Personal best. Clean through the chicane." },
  { id: "l2", name: "Lap 7, 1:43.077", note: "Lift in turn 9 cost a tenth." },
  { id: "l3", name: "Lap 9, 1:44.902", note: "Traffic at the hairpin." },
] as const;

const TRACKS = [
  { id: "monza", label: "Monza", detail: "5.79 km" },
  { id: "spa", label: "Spa-Francorchamps", detail: "7.00 km" },
  { id: "suzuka", label: "Suzuka", detail: "5.81 km" },
  { id: "imola", label: "Imola", detail: "4.91 km" },
] as const;
type TrackId = (typeof TRACKS)[number]["id"];

function DialogDemos() {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState(false);
  const [form, setForm] = useState(false);
  const [name, setName] = useState("Quali low fuel");
  const [track, setTrack] = useState<TrackId>("monza");
  const [shared, setShared] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [analysis, setAnalysis] = useState(false);
  const [deleteLap, setDeleteLap] = useState(false);
  const [lap, setLap] = useState<(typeof LAPS)[number] | null>(null);
  const edited = name !== "Quali low fuel" || track !== "monza" || shared;

  const resetForm = () => {
    setName("Quali low fuel");
    setTrack("monza");
    setShared(false);
  };

  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Dialogs (Overlay)">
        Modal and ConfirmDialog on the one dialog base. Esc closes the top one only, Tab stays inside, the focus goes
        back where it was, and the page below takes no input.
      </CardHead>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>
          Delete ghost lap
        </Button>
        <Button size="sm" onClick={() => setInfo(true)}>
          What is a ghost?
        </Button>
        <Button size="sm" onClick={() => setForm(true)}>
          Save setup
        </Button>
        <Button size="sm" onClick={() => setAnalysis(true)}>
          Lap analysis
        </Button>
      </div>
      <div className="flex flex-col gap-1">
        <span className="lc-field-label">Laps (a dialog whose content comes from the row that opened it)</span>
        {LAPS.map((l) => (
          <Button key={l.id} size="sm" variant="ghost" className="justify-start" onClick={() => setLap(l)}>
            {l.name}
          </Button>
        ))}
      </div>

      <ConfirmDialog
        open={confirm}
        title="Delete this ghost lap?"
        confirmLabel="Delete"
        busy={busy}
        icon={<Icon name="delete" />}
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          setBusy(true);
          window.setTimeout(() => {
            setBusy(false);
            setConfirm(false);
          }, 1200);
        }}
      >
        The ghost of your 1:42.318 at Monza goes for good. Your lap time stays on the board.
      </ConfirmDialog>

      <ConfirmDialog
        open={info}
        tone="info"
        title="Ghost laps"
        confirmLabel="Got it"
        icon={<Icon name="ghost" />}
        onConfirm={() => setInfo(false)}
        onCancel={() => setInfo(false)}
      >
        A ghost is a recording of a lap that drives beside you, so you can see where you gain and lose time.
      </ConfirmDialog>

      <Modal
        open={form}
        size="md"
        title="Save setup"
        onClose={() => (edited ? setDiscard(true) : setForm(false))}
        footer={
          <div className="flex flex-wrap justify-end gap-2.5">
            <Button variant="ghost" onClick={() => (edited ? setDiscard(true) : setForm(false))}>
              Cancel
            </Button>
            <Button variant="primary" data-nav-default="" onClick={() => setForm(false)}>
              Save
            </Button>
          </div>
        }
      >
        <TextField label="Setup name" value={name} onChange={setName} hint="Shown in the garage and on the board" />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="lc-row-label">Track</span>
          <Select aria-label="Track" options={TRACKS} value={track} onChange={setTrack} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="lc-row-label">
            Share with friends <InfoTip label="Share with friends" content="Friends can load it in their garage. They cannot change yours." />
          </span>
          <Toggle aria-label="Share with friends" checked={shared} onChange={setShared} />
        </div>
        <Caption>
          Change something, then Cancel or Esc: a confirmation opens over this dialog. Open Track and press the dim area:
          the list closes, the dialog stays.
        </Caption>
      </Modal>

      <ConfirmDialog
        open={discard}
        title="Discard your changes?"
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        onCancel={() => setDiscard(false)}
        onConfirm={() => {
          setDiscard(false);
          setForm(false);
          resetForm();
        }}
      >
        The setup is not saved.
      </ConfirmDialog>

      <Modal
        open={analysis}
        title="Lap analysis"
        subtitle={<span className="lc-hint">Monza, lap 4</span>}
        onClose={() => setAnalysis(false)}
        footer={
          <div className="flex justify-end">
            <Button
              variant="danger"
              onClick={() => {
                // The dialog gives way to a confirmation in the same moment: the focus comes back to Lap analysis
                setAnalysis(false);
                setDeleteLap(true);
              }}
            >
              Delete lap
            </Button>
          </div>
        }
      >
        <div className="grid grid-cols-3 gap-3">
          {["Sector 1 27.881", "Sector 2 36.402", "Sector 3 38.035"].map((s) => (
            <div key={s} className="rounded-lc-tile bg-lc-titanium p-3 lc-data">
              {s}
            </div>
          ))}
        </div>
        <Caption>Delete lap swaps this dialog for a confirmation in one step.</Caption>
      </Modal>

      <ConfirmDialog
        open={deleteLap}
        title="Delete lap 4?"
        confirmLabel="Delete"
        onCancel={() => setDeleteLap(false)}
        onConfirm={() => setDeleteLap(false)}
      >
        Its telemetry and ghost go with it.
      </ConfirmDialog>

      <Modal open={lap !== null} size="md" title={lap?.name ?? ""} onClose={() => setLap(null)}>
        <p className="lc-body m-0">{lap?.note}</p>
        <Caption>Closing clears the row, yet the dialog keeps its words while it fades.</Caption>
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

const CORNERS: { id: string; label: string; place: string }[] = [
  { id: "ts", label: "Top start", place: "top-2 start-2" },
  { id: "te", label: "Top end", place: "top-2 end-2" },
  { id: "c", label: "Centre", place: "top-1/2 start-1/2 -translate-x-1/2 -translate-y-1/2 rtl:translate-x-1/2" },
  { id: "bs", label: "Bottom start", place: "bottom-2 start-2" },
  { id: "be", label: "Bottom end", place: "bottom-2 end-2" },
];

function RecordCard() {
  return (
    <div className="flex flex-col gap-2">
      <span className="lc-row-label">Track record</span>
      <span className="lc-data text-lc-chalk">1:41.004</span>
      <span className="lc-hint">Set at Monza in a GT3 car, dry, 24 laps ago. A long line here shows how the card wraps.</span>
    </div>
  );
}

function PopoverStage({ framed = false }: { framed?: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [side, setSide] = useState<FloatingSide>("bottom");
  const [align, setAlign] = useState<FloatingAlign>("start");
  const anchors = useRef<Record<string, HTMLButtonElement | null>>({});
  const [track, setTrack] = useState<TrackId>("spa");
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {framed ? null : (
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            aria-label="Side"
            size="sm"
            options={[
              { id: "bottom", label: "Below" },
              { id: "top", label: "Above" },
            ]}
            value={side}
            onChange={setSide}
          />
          <Segmented
            aria-label="Align"
            size="sm"
            options={[
              { id: "start", label: "Start" },
              { id: "center", label: "Centre" },
              { id: "end", label: "End" },
            ]}
            value={align}
            onChange={setAlign}
          />
        </div>
      )}
      <div className={cx("relative rounded-lc-tile border border-dashed border-white/15", framed ? "min-h-0 flex-1" : "h-72")}>
        {CORNERS.map((c) => (
          <div key={c.id} className={cx("absolute", c.place)}>
            <Button
              ref={(el: HTMLButtonElement | null) => {
                anchors.current[c.id] = el;
              }}
              size="sm"
              aria-haspopup="dialog"
              aria-expanded={openId === c.id}
              onClick={() => setOpenId((o) => (o === c.id ? null : c.id))}
            >
              {c.label}
            </Button>
          </div>
        ))}
        <div className="absolute end-2 top-1/2 -translate-y-1/2">
          <Select aria-label="Track" compact options={TRACKS} value={track} onChange={setTrack} />
        </div>
      </div>
      <Popover
        open={openId !== null}
        anchor={openId ? anchors.current[openId] : null}
        onClose={(why) => {
          const from = openId ? anchors.current[openId] : null;
          setOpenId(null);
          if (why === "escape" || why === "back") from?.focus({ preventScroll: true });
        }}
        side={side}
        align={align}
        width={280}
        maxHeight={320}
        role="dialog"
        aria-label="Track record"
        className="flex flex-col gap-2.5 overflow-y-auto rounded-lc-tile border border-white/10 bg-lc-carbon/98 p-3.5 text-lc-chalk shadow-lc-pop"
      >
        <RecordCard />
      </Popover>
    </div>
  );
}

function PopoverDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Popover">
        Anchored to a control and kept inside the frame: it flips to the side with room and shifts off the edges, start
        and end mirrored right to left. Esc, a press outside, the page scrolling under it, or Back close it.
      </CardHead>
      <PopoverStage />
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

function TooltipDemo() {
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Tooltip">
        Rest the pointer on a control (400 ms), or land the keyboard or pad cursor on it (at once); the next one along
        shows without the wait. On a touch screen, hold the control, or tap the (i).
      </CardHead>
      <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Session">
        <IconButton icon={<Icon name="restart" />} aria-label="Restart" title="Restart the session" />
        <IconButton icon={<Icon name="replay" />} aria-label="Save replay" title="Save replay" />
        <IconButton icon={<Icon name="lapTimes" />} aria-label="Telemetry" title="Open the telemetry of your last lap" />
        <IconButton icon={<Icon name="settings" />} aria-label="Settings" tooltip="Settings (Esc then S)" />
        <IconButton icon={<Icon name="leave" />} aria-label="Leave" title="Back to the title screen" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="primary" disabledReason="Finish the out lap first">
          Start flying lap
        </Button>
        <span className="lc-row-label inline-flex items-center gap-1">
          Brake bias
          <InfoTip label="Brake bias" content="More to the front stops the car straighter; more to the rear turns it in sooner but locks the rears." />
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

const STEPS = [
  { id: "car", label: "Car", rows: ["GT3 Evo", "GT4 Sport", "Formula Junior", "Touring 2.0", "Prototype LMP3", "Classic 65"] },
  { id: "track", label: "Track", rows: ["Monza", "Spa-Francorchamps", "Suzuka", "Imola", "Brands Hatch", "Laguna Seca", "Zandvoort"] },
  { id: "conditions", label: "Conditions", rows: ["Dry, midday", "Dry, golden hour", "Damp, drying", "Wet", "Night"] },
] as const;
type StepId = (typeof STEPS)[number]["id"];

function TransitionDemo() {
  const [step, setStep] = useState<StepId>("car");
  const [way, setWay] = useState<TransitionDirection>("lateral");
  const [stagger, setStagger] = useState(true);
  const index = STEPS.findIndex((s) => s.id === step);
  const current = STEPS[index];
  const go = (dir: 1 | -1) => {
    const next = STEPS[index + dir];
    if (!next) return;
    setWay(dir > 0 ? "forward" : "back");
    setStep(next.id);
  };
  const panelId = useId();
  return (
    <div className={`${CARD} flex flex-col gap-4`}>
      <CardHead title="Screen transition">
        The old content fades out over the same box while the new slides a few px in, in 250 ms at most. Tabs move
        sideways by their order, Back and Next as steps. Continue sits in the content: pressed from the keyboard, the
        cursor moves on into the next step at once.
      </CardHead>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs
          aria-label="Race setup"
          tabs={STEPS.map((s) => ({ id: s.id, label: s.label }))}
          value={step}
          onChange={(id) => {
            setWay("lateral");
            setStep(id);
          }}
          panelId={panelId}
          size="sm"
        />
        <label className="flex items-center gap-2.5">
          <span className="lc-row-label">Stagger</span>
          <Toggle aria-label="Stagger" checked={stagger} onChange={setStagger} hideState />
        </label>
      </div>
      {/* The panel's id sits outside the content that changes, so it is never in the page twice */}
      <div id={panelId} role="tabpanel" aria-label={current.label}>
        <ScreenTransition
          id={step}
          index={index}
          direction={way}
          stagger={stagger}
          className="min-h-80"
          layerClassName="flex flex-col gap-1.5"
        >
          <span className="lc-field-label">{current.label}: choose one</span>
          {current.rows.map((r, i) => (
            <Button key={r} size="sm" variant="secondary" className="justify-start" data-nav-default={i === 0 ? "" : undefined}>
              {r}
            </Button>
          ))}
          {STEPS[index + 1] ? (
            <Button size="sm" variant="primary" className="self-end" onClick={() => go(1)}>
              Continue to {STEPS[index + 1].label}
            </Button>
          ) : null}
        </ScreenTransition>
      </div>
      <div className="flex justify-between gap-2">
        <Button size="sm" variant="ghost" icon={<Icon name="previous" />} disabledReason={index === 0 ? "This is the first step" : undefined} onClick={() => go(-1)}>
          Back
        </Button>
        <Button size="sm" variant="primary" disabledReason={index === STEPS.length - 1 ? "This is the last step" : undefined} onClick={() => go(1)}>
          Next
        </Button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

/**
 * Three screens, simulated: the page gets a UI frame over the middle third of the window, as the game makes one on a
 * triple-screen rig, and the layers opened inside it place and clip themselves to it.
 */
function TripleFrame({ onClose }: { onClose: () => void }) {
  const [rect, setRect] = useState(() => centreFrame(window.innerWidth, window.innerHeight));
  const [dialog, setDialog] = useState(false);
  useEffect(() => {
    const onResize = () => setRect(centreFrame(window.innerWidth, window.innerHeight));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => {
    setUiFrame(rect);
    return () => setUiFrame(null);
  }, [rect]);
  return (
    <div
      id={UI_FRAME_ID}
      className="fixed inset-y-0 z-(--z-lc-results)"
      style={{
        left: rect.x,
        width: rect.w,
        containerType: "size",
        contain: "layout paint",
        boxShadow: "0 0 0 100vmax color-mix(in srgb, var(--color-lc-void) 80%, transparent)",
      }}
    >
      <div className="flex h-full flex-col gap-3 border-x border-dashed border-lc-volt/40 bg-lc-void p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="lc-row-label">Centre screen</span>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => setDialog(true)}>
              Open a dialog
            </Button>
            <IconButton size="sm" icon={<Icon name="close" />} aria-label="Leave three screens" title="Leave three screens" onClick={onClose} />
          </div>
        </div>
        <PopoverStage framed />
      </div>
      <ConfirmDialog
        open={dialog}
        tone="info"
        title="On the centre screen"
        confirmLabel="Close"
        onConfirm={() => setDialog(false)}
        onCancel={() => setDialog(false)}
      >
        This dialog sits in the frame, so its scrim and sheet stop at the centre screen instead of spanning all three.
      </ConfirmDialog>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------------------------------- */

export function LayersSection() {
  // The page follows the device in use as the game does (<html data-input>), which the tooltips read
  useInputMode();
  const [motion, setMotion] = useMotionChoice();
  const [triple, setTriple] = useState(false);
  return (
    <section className="flex flex-col gap-3" aria-labelledby="kit-layers">
      <div className="flex flex-col gap-2">
        <h2 id="kit-layers" className="lc-h2 text-lc-chalk">
          Motion and layers
        </h2>
        <p className="lc-hint max-w-2xl">
          The parts that come and go: Presence under all of them, Overlay under every dialog, Popover, Tooltip and
          ScreenTransition. docs/DESIGN.md §6 and §10.
        </p>
      </div>
      <div className={`${CARD} flex flex-wrap items-center gap-x-6 gap-y-3`}>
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
            value={motion}
            onChange={setMotion}
          />
        </div>
        <Button size="sm" variant="secondary" onClick={() => setTriple(true)}>
          Simulate three screens
        </Button>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <DialogDemos />
        <PresenceDemo />
        <PopoverDemo />
        <TooltipDemo />
        <div className="lg:col-span-2">
          <TransitionDemo />
        </div>
      </div>
      {triple ? <TripleFrame onClose={() => setTriple(false)} /> : null}
    </section>
  );
}
