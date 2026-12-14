"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Button,
  ConfirmDialog,
  MediaTile,
  Modal,
  NavList,
  NotificationCard,
  NotificationSlot,
  notify,
  Overlay,
  ProgressBar,
  PromptPill,
  ScreenTransition,
  Sheet,
  Stagger,
  TextField,
  Toggle,
  Tooltip,
  useSlidingIndicator,
  type FieldEscape,
  type NotificationItem,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";

/*
 * The kit's later additions, each shown where a screen would use it: the second line driving messages and prompts take,
 * the non-modal layer, Esc in a dialog's field, the slot a screen places, the jump over a screen, the display roles,
 * MediaTile's tooltip, preview and arriving picture, glass through a fade, Stagger once, the motion helpers, Arabic
 * spacing in a subtree and the progress bar's sign of life. Every demo carries a data-kit-demo name the checks use.
 */

const CARD = "rounded-lc-card border border-white/9 bg-lc-carbon/82 p-4.5";

function CardHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="lc-h3">{title}</h3>
      {children ? <p className="lc-hint">{children}</p> : null}
    </div>
  );
}

function Demo({ name, title, children, hint }: { name: string; title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div data-kit-demo={name} className={`${CARD} flex min-w-0 flex-col gap-4`}>
      <CardHead title={title}>{hint}</CardHead>
      {children}
    </div>
  );
}

/** A message as the store would hand it to a renderer, for drawing one on its own */
function item(over: Partial<NotificationItem> & Pick<NotificationItem, "id" | "title">): NotificationItem {
  return {
    key: null,
    slot: "top",
    place: "top",
    tone: "info",
    priority: "normal",
    detail: null,
    icon: null,
    progress: null,
    actions: [],
    hint: null,
    dismissible: true,
    driving: true,
    announce: null,
    status: "shown",
    count: 1,
    said: 0,
    order: 0,
    total: null,
    left: null,
    running: false,
    ...over,
  };
}

/* ---- Second lines while driving --------------------------------------------------------------------------------- */

function DrivingLines() {
  return (
    <Demo
      name="quiet-detail"
      title="Driving messages with a second line"
      hint="Quiet (driving) cards wrap a long title to two lines and show a one-line detail when there is one; a prompt shows its detail under the message. With neither, the compact height stays."
    >
      <div className="flex flex-col items-start gap-2.5 rounded-lc-tile bg-linear-120 from-lc-keyline to-lc-void p-4">
        <div data-kit-quiet="plain" className="max-w-full">
          <NotificationCard quiet item={item({ id: "q1", title: "Pit lane open" })} />
        </div>
        <div data-kit-quiet="detail" className="w-80 max-w-full">
          <NotificationCard quiet item={item({ id: "q2", tone: "caution", title: "Tyres are cold", detail: "Take it easy for a lap before you push" })} />
        </div>
        <div data-kit-quiet="long" className="w-80 max-w-full">
          <NotificationCard
            quiet
            item={item({ id: "q3", tone: "success", title: "Personal best in sector 2, and the fastest of anyone on this circuit today" })}
          />
        </div>
      </div>
      <div className="flex flex-col items-center gap-2.5">
        <div data-kit-pill="plain" className="max-w-full">
          <PromptPill icon={<Icon name="controller" size="md" />} actions={[{ label: "Pair", onPress: () => {} }]} onDismiss={() => {}}>
            Pair your DualSense for trigger feedback
          </PromptPill>
        </div>
        <div data-kit-pill="detail" className="max-w-full">
          <PromptPill
            icon={<Icon name="controller" size="md" />}
            detail="Settings, Controls: it takes a few seconds"
            actions={[{ label: "Pair", onPress: () => {} }]}
            onDismiss={() => {}}
          >
            Pair your DualSense for trigger feedback
          </PromptPill>
        </div>
        <div data-kit-pill="compact-detail" className="max-w-full">
          <PromptPill compact tone="info" detail="Box this lap for wets" hint={{ keys: "P", pad: "y", label: "Pit" }}>
            Rain in 2 minutes
          </PromptPill>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          data-kit-fire="bottom-detail"
          onClick={() =>
            notify({
              id: "kit-bottom-detail",
              slot: "bottom",
              icon: <Icon name="controller" size="md" />,
              title: "Pair your DualSense for trigger feedback",
              detail: "Settings, Controls: it takes a few seconds",
              actions: [{ label: "Pair", onPress: () => {} }],
            })
          }
        >
          A prompt with a detail, through the centre
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-kit-fire="top-detail"
          onClick={() => notify({ id: "kit-top-detail", tone: "caution", title: "Tyres are cold", detail: "Take it easy for a lap before you push" })}
        >
          A message with a detail
        </Button>
      </div>
    </Demo>
  );
}

/* ---- A card that does not hold the page ------------------------------------------------------------------------- */

function NonModalCard() {
  const [card, setCard] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [presses, setPresses] = useState(0);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const later = (fn: () => void, ms: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, ms);
  };
  return (
    <Demo
      name="non-modal"
      title="Overlay, not modal"
      hint="modal={false}: no scrim, no focus trap, no first focus, and the page stays usable. It enters and leaves like a dialog and is a layer: Esc closes it while it holds the cursor or no dialog is open; a dialog opened with it up takes its own Esc first."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" data-kit-open="card" onClick={() => setCard(true)}>
          Show the card
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-kit-open="card-then-dialog"
          onClick={() => {
            setCard(true);
            later(() => setDialog(true), 300);
          }}
        >
          Card, then a dialog
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-kit-open="dialog-then-card"
          onClick={() => {
            setDialog(true);
            later(() => setCard(true), 600);
          }}
        >
          Dialog, then a card
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" data-kit-count={presses} onClick={() => setPresses((n) => n + 1)}>
          A control on the page
        </Button>
        <span className="lc-hint">Pressed {presses} times</span>
      </div>
      <Overlay
        open={card}
        modal={false}
        onDismiss={() => setCard(false)}
        aria-label="Graphics acceleration is off"
        layerClassName="items-end justify-end p-4 pb-24"
      >
        <Sheet data-kit-card="" className="flex w-[26rem] max-w-full flex-col gap-4 bg-lc-carbon/95 p-5">
          <div className="flex items-start gap-3">
            <span aria-hidden className="mt-px inline-flex shrink-0 text-lc-caution">
              <Icon name="warning" size="md" />
            </span>
            <div className="flex min-w-0 flex-col gap-1.5">
              <h3 className="lc-h3 m-0">Graphics acceleration is off</h3>
              <p className="lc-hint m-0">I&apos;m drawing on the processor, so the game will be slow. Turn graphics acceleration on in your browser&apos;s settings, then reload.</p>
            </div>
          </div>
          <div className="flex justify-end">
            <Button size="sm" variant="secondary" onClick={() => setCard(false)}>
              Got it
            </Button>
          </div>
        </Sheet>
      </Overlay>
      <ConfirmDialog
        open={dialog}
        title="Leave the lobby?"
        confirmLabel="Leave"
        onConfirm={() => setDialog(false)}
        onCancel={() => setDialog(false)}
      >
        The card stays up behind this dialog. Esc closes the dialog first.
      </ConfirmDialog>
    </Demo>
  );
}

/* ---- Esc in a dialog's field ------------------------------------------------------------------------------------ */

function FieldEscapeDemo() {
  const [mode, setMode] = useState<FieldEscape | null>(null);
  const [name, setName] = useState("Monza low drag");
  const [search, setSearch] = useState("");
  const [closed, setClosed] = useState(0);
  return (
    <Demo
      name="field-escape"
      title="Esc in a dialog's field"
      hint="fieldEscape on Overlay and Modal. close (the default): Esc closes, as before. leave: an edit in progress is left first, onto the next control. clear: a field with text is emptied first. An untouched field still closes on the first Esc."
    >
      <div className="flex flex-wrap items-center gap-2">
        {(["close", "leave", "clear"] as const).map((m) => (
          <Button key={m} size="sm" variant={m === "close" ? "secondary" : "ghost"} data-kit-open={`field-${m}`} onClick={() => setMode(m)}>
            fieldEscape=&quot;{m}&quot;
          </Button>
        ))}
        <span className="lc-hint" data-kit-closed={closed}>
          Closed {closed} times
        </span>
      </div>
      <Modal
        open={mode !== null}
        onClose={() => {
          setMode(null);
          setClosed((n) => n + 1);
        }}
        title="Save setup"
        size="md"
        fieldEscape={mode ?? "close"}
        footer={
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setMode(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" data-kit-save="" onClick={() => setMode(null)}>
              Save
            </Button>
          </div>
        }
      >
        <TextField label="Setup name" value={name} onChange={setName} data-kit-field="name" />
        <TextField label="Find a setup" value={search} onChange={setSearch} placeholder="Type to filter" data-kit-field="search" />
        <p className="lc-hint m-0" data-kit-mode={mode ?? ""}>
          Esc here: {mode}
        </p>
      </Modal>
    </Demo>
  );
}

/* ---- A slot the screen places ----------------------------------------------------------------------------------- */

function SlotPosition() {
  return (
    <Demo
      name="slot-position"
      title="NotificationSlot, placed by the screen"
      hint="position takes the slot's box out of the flow (absolute, fixed, sticky; null for none) and className places it, since cx does not merge classes. Default relative, as before."
    >
      <div data-kit-slot-host="" className="relative h-44 overflow-hidden rounded-lc-tile border border-white/9 bg-lc-well p-4">
        <p className="lc-hint m-0">A screen&apos;s own panel. Its messages sit along its foot, over the content.</p>
        <NotificationSlot slot="kit-placed" edge="bottom" position="absolute" className="inset-x-0 bottom-3 px-3" label="Messages on this panel" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          data-kit-fire="placed"
          onClick={() => notify({ slot: "kit-placed", tone: "success", title: "Setup saved", id: "kit-placed-1" })}
        >
          A message in the panel
        </Button>
      </div>
    </Demo>
  );
}

/* ---- Display roles -------------------------------------------------------------------------------------------- */

const DISPLAY_ROLES = [
  { cls: "text-lc-row-lg", face: "lc-title", title: "Row label, large", spec: "16 px / 1.25", sample: "Driving aids" },
  { cls: "text-lc-tile", face: "lc-title", title: "Tile title", spec: "17 px / 1.25", sample: "Spa-Francorchamps" },
  { cls: "text-lc-stat", face: "lc-data", title: "Stat numeral", spec: "20 px / 1", sample: "1,284" },
  { cls: "text-lc-panel", face: "lc-disp", title: "Panel title", spec: "24 px / 1.1", sample: "Driver profile" },
  { cls: "text-lc-hero", face: "lc-disp", title: "Hero title", spec: "44 px / 0.95", sample: "P1" },
] as const;

function DisplayRoles() {
  return (
    <Demo
      name="display-roles"
      title="Display roles"
      hint="The larger sizes as size roles: a size and a default line height, the face from the element. A leading-* on the same element still wins."
    >
      <div className="flex flex-col gap-3">
        {DISPLAY_ROLES.map((r) => (
          <div key={r.cls} className="flex flex-col gap-1 border-t border-lc-line pt-3 first:border-t-0 first:pt-0">
            <div className="flex items-baseline justify-between gap-3">
              <span className="lc-row-label">{r.title}</span>
              <span className="lc-data text-lc-slate">
                {r.cls}, {r.spec}
              </span>
            </div>
            <span data-kit-role={r.cls} className={`${r.face} ${r.cls} text-lc-chalk`}>
              {r.sample}
            </span>
          </div>
        ))}
      </div>
    </Demo>
  );
}

/* ---- MediaTile: names, preview, pictures that arrive ------------------------------------------------------------ */

const PICTURE = "/home/hero-960.webp";

function TileDemo() {
  const [preview, setPreview] = useState("spa");
  const [arrival, setArrival] = useState(0);
  const [refTag, setRefTag] = useState("none yet");
  const [tab, setTab] = useState("assists");
  const tagOf = (el: HTMLElement | null) => {
    if (el) setRefTag(el.tagName.toLowerCase());
  };
  const picture = (src: string) => <img src={src} alt="" className="object-cover" />;
  return (
    <Demo
      name="media-tile"
      title="MediaTile: cut names, preview, arriving pictures"
      hint="A name the tile cuts short shows in full in a tooltip (no native title). previewed is a restrained marker, apart from the cursor and chosen. imageArrive fades a picture in once decoded and shows a cached one at once. The tile takes a ref, so a Tooltip can wrap it."
    >
      <div className="grid grid-cols-3 gap-3">
        <div data-kit-tile="cut">
          <MediaTile
            media={picture(PICTURE)}
            title="Autodromo Nazionale di Monza, Grand Prix circuit"
            meta="5.79 km, 11 turns"
            previewed={preview === "monza"}
            onSelect={() => setPreview("monza")}
          />
        </div>
        <div data-kit-tile="previewed">
          <MediaTile media={picture(PICTURE)} title="Spa" meta="7.00 km" previewed={preview === "spa"} onSelect={() => setPreview("spa")} />
        </div>
        <div data-kit-tile="chosen">
          <MediaTile media={picture(PICTURE)} title="Suzuka" meta="5.81 km" chosen previewed={preview === "suzuka"} onSelect={() => setPreview("suzuka")} />
        </div>
        <div data-kit-tile="arrive">
          <MediaTile
            imageArrive
            media={picture(arrival ? `${PICTURE}?arrive=${arrival}` : PICTURE)}
            title="A new picture"
            meta={arrival ? `Loaded ${arrival} times` : "Cached: at once"}
            onSelect={() => setArrival((n) => n + 1)}
          />
        </div>
        <div data-kit-tile="wrapped">
          <Tooltip content="I unlock this once you finish the GT4 cup">
            <MediaTile
              tooltip={false}
              media={picture(PICTURE)}
              title="Nordschleife"
              meta="Locked"
              onSelect={() => {}}
              controlProps={{ ref: tagOf, "data-kit-wrapped": "" }}
            />
          </Tooltip>
        </div>
        <div className="flex flex-col justify-center gap-1">
          <span className="lc-hint">Press the fourth tile for a picture that is not cached.</span>
          <Button size="sm" variant="ghost" data-kit-cached="" onClick={() => setArrival(0)}>
            The cached one
          </Button>
          <span className="lc-hint" data-kit-ref={refTag}>
            controlProps ref: {refTag}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <span className="lc-hint">NavList as an icon rail: each name in a tooltip, not a native title.</span>
        <div data-kit-rail="" className="w-fit">
          <NavList
            iconRail
            aria-label="Settings sections"
            value={tab}
            onChange={setTab}
            items={[
              { id: "assists", label: "Driving aids", icon: <Icon name="wheel" /> },
              { id: "camera", label: "Cameras", icon: <Icon name="camera" /> },
              { id: "graphics", label: "Graphics", icon: <Icon name="graphics" /> },
            ]}
          />
        </div>
      </div>
    </Demo>
  );
}

/* ---- Glass through a fade ---------------------------------------------------------------------------------------- */

const GLASS_STEPS = ["Lap times", "Sectors", "Tyres"] as const;

function GlassFade() {
  const [step, setStep] = useState(0);
  const [glass, setGlass] = useState(true);
  return (
    <Demo
      name="glass-fade"
      title="Glass through a screen change"
      hint="A blur reads only what is behind it inside the nearest box under full opacity, so a fading layer shows its glass sharp until the fade ends. ScreenTransition glass: the layer only moves and the glass sheet fades itself, keeping its blur."
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" data-kit-glass-next="" onClick={() => setStep((n) => (n + 1) % GLASS_STEPS.length)}>
          Next
        </Button>
        <label className="flex items-center gap-2.5" data-kit-glass-toggle="">
          <span className="lc-row-label">glass</span>
          <Toggle aria-label="glass" checked={glass} onChange={setGlass} hideState />
        </label>
      </div>
      <div
        data-kit-glass-stage=""
        className="relative overflow-hidden rounded-lc-tile p-6 [background:repeating-linear-gradient(90deg,var(--color-lc-chalk)_0_3px,var(--color-lc-void)_3px_8px)]"
      >
        <ScreenTransition id={step} direction="forward" index={step} glass={glass} className="min-h-40">
          {/* lc-glass's own blur reaches only Safari (globals.css, see DESIGN.md's to-do), so the sheet names its blur */}
          <div data-kit-glass-sheet="" className="lc-glass flex h-40 backdrop-blur-[20px] flex-col justify-end gap-1 rounded-lc-card p-5">
            <span className="lc-h3">{GLASS_STEPS[step]}</span>
            <span className="lc-hint">The stripes stay soft behind the glass all through the change.</span>
          </div>
        </ScreenTransition>
      </div>
    </Demo>
  );
}

/* ---- Stagger once, and a sliding marker for a group drawn later ------------------------------------------------- */

const ENTRIES = ["Monza", "Spa", "Suzuka", "Imola", "Interlagos", "Silverstone"];

function StaggerOnce() {
  const [onlyShort, setOnlyShort] = useState(false);
  const [round, setRound] = useState(0);
  const shown = ENTRIES.filter((e) => !onlyShort || e.length <= 5);
  const list = (once: boolean) => (
    <Stagger key={`${once}-${round}`} as="ul" once={once} aria-label={once ? "Played once" : "Played every time"} className="flex flex-col gap-1">
      {shown.map((e) => (
        <li key={e} data-kit-entry={e} className="rounded-lc-row bg-white/4 px-3 py-1.5 text-lc-ui-sm">
          {e}
        </li>
      ))}
    </Stagger>
  );
  return (
    <Demo
      name="stagger-once"
      title="Stagger once"
      hint="With once, the entries come in as the list mounts and an entry a filter brings back is simply there. Without it, each one brought back rises again."
    >
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" data-kit-filter="" onClick={() => setOnlyShort((v) => !v)}>
          {onlyShort ? "Show all" : "Short names only"}
        </Button>
        <Button size="sm" variant="ghost" data-kit-remount="" onClick={() => setRound((n) => n + 1)}>
          Mount again
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div data-kit-stagger="once" className="flex flex-col gap-1.5">
          <span className="lc-hint">once</span>
          {list(true)}
        </div>
        <div data-kit-stagger="always" className="flex flex-col gap-1.5">
          <span className="lc-hint">without</span>
          {list(false)}
        </div>
      </div>
    </Demo>
  );
}

const CHOICES = ["Dry", "Damp", "Wet"];

function LateTrack() {
  const [shown, setShown] = useState(false);
  const [choice, setChoice] = useState("Damp");
  const [long, setLong] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);
  const { indicatorRef, ready } = useSlidingIndicator(trackRef, "[aria-checked=true]", choice, CHOICES.join());
  return (
    <Demo
      name="late-track"
      title="A sliding marker for a group drawn later"
      hint="useSlidingIndicator watches the group from when it appears, not only from mount: the marker is placed, and follows a label that grows."
    >
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" data-kit-late-show="" onClick={() => setShown((v) => !v)}>
          {shown ? "Hide the group" : "Draw the group"}
        </Button>
        <Button size="sm" variant="ghost" data-kit-late-long="" onClick={() => setLong((v) => !v)}>
          {long ? "Short label" : "Long label"}
        </Button>
      </div>
      {shown ? (
        <div ref={trackRef} role="radiogroup" aria-label="Track" data-kit-late-track="" className="relative flex w-fit gap-1 rounded-lc-pill bg-white/4 p-1">
          <span
            ref={indicatorRef}
            aria-hidden
            data-kit-late-marker=""
            className={`lc-indicator rounded-lc-pill bg-lc-chalk/15 ${ready ? "" : "invisible"}`}
          />
          {CHOICES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === choice}
              data-kit-late-choice={c}
              onClick={() => setChoice(c)}
              className={`relative rounded-lc-pill px-4 py-1.5 text-lc-ui-sm ${c === choice && !ready ? "bg-lc-chalk/15" : ""}`}
            >
              {c === "Damp" && long ? "Damp, drying from the racing line" : c}
            </button>
          ))}
        </div>
      ) : null}
      <span className="lc-hint" data-kit-late-ready={String(ready)}>
        ready: {String(ready)}
      </span>
    </Demo>
  );
}

/* ---- Motion helpers: edge arrivals, a scene fade, an arrival that keeps its translate --------------------------- */

const EDGES = ["top", "bottom", "start", "end"] as const;

function MotionHelpers() {
  const [round, setRound] = useState(0);
  const [gone, setGone] = useState(false);
  return (
    <Demo
      name="motion-helpers"
      title="Edge arrivals and a scene fade"
      hint="lc-arrive-top, -bottom, -start and -end come 10 px in from that side (start and end follow the writing direction). lc-arrive keeps an element's own translate utility. lc-fade-scene fades at scene length."
    >
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" data-kit-arrive-again="" onClick={() => setRound((n) => n + 1)}>
          Arrive again
        </Button>
        <Button size="sm" variant="ghost" data-kit-scene-toggle="" onClick={() => setGone((v) => !v)}>
          {gone ? "Bring the screen back" : "Fade the screen out"}
        </Button>
      </div>
      <div className="grid grid-cols-4 gap-3">
        {EDGES.map((edge) => (
          <div
            key={`${edge}-${round}`}
            data-kit-edge={edge}
            className={`lc-arrive-${edge} rounded-lc-tile bg-white/4 px-3 py-4 text-center text-lc-ui-sm`}
          >
            From the {edge}
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <div className="relative h-10 w-64 rounded-lc-tile bg-lc-well">
          <span
            key={round}
            data-kit-arrive-translate=""
            className="lc-arrive absolute top-1/2 left-0 -translate-y-1/2 translate-x-6 rounded-lc-pill bg-lc-chalk/15 px-3 py-1 text-lc-caption"
          >
            Held at 24 px
          </span>
        </div>
        <div
          data-kit-scene=""
          className={`lc-fade-scene flex h-10 flex-1 items-center justify-center rounded-lc-tile bg-lc-titanium text-lc-ui-sm ${gone ? "opacity-0" : ""}`}
        >
          The loading screen
        </div>
      </div>
    </Demo>
  );
}

/* ---- An Arabic part on a page in another language ---------------------------------------------------------------- */

function ArabicPart() {
  return (
    <Demo
      name="arabic-part"
      title="An Arabic part on a page in another language"
      hint="Arabic letters join, so tracking comes off inside anything marked lang=ar, not only when the whole page is in Arabic. The same tracked label in English keeps its spacing beside it."
    >
      <div className="grid grid-cols-2 gap-4">
        <div lang="ar" dir="rtl" data-kit-ar="" className="lc-lbl rounded-lc-tile bg-white/4 px-4 py-3">
          <span data-kit-ar-inner="" className="lc-chip-text">
            جارٍ تحميل الحلبة
          </span>
        </div>
        <div data-kit-en="" className="lc-lbl rounded-lc-tile bg-white/4 px-4 py-3">
          <span data-kit-en-inner="" className="lc-chip-text">
            Loading the circuit
          </span>
        </div>
      </div>
    </Demo>
  );
}

/* ---- A progress bar that shows it is alive ------------------------------------------------------------------------ */

function PulseBars() {
  return (
    <Demo
      name="progress-pulse"
      title="Progress that shows it is alive"
      hint="pulse: the leading edge glows and dims, opacity only, so a loading screen shows a sign of life under reduced motion, on iOS, and while the page is too busy to draw. Indeterminate, the still band breathes. Off by default."
    >
      <div className="grid grid-cols-[8rem_1fr] items-center gap-x-4 gap-y-3">
        <span className="lc-hint">pulse</span>
        <ProgressBar value={0.42} pulse label="Loading the circuit" className="w-full" />
        <span className="lc-hint">pulse, at the start</span>
        <ProgressBar value={0} pulse label="Starting the download" className="w-full" />
        <span className="lc-hint">pulse, no measure</span>
        <ProgressBar value="indeterminate" pulse label="Getting ready" className="w-full" />
        <span className="lc-hint">as before</span>
        <ProgressBar value={0.42} label="Loading the circuit" className="w-full" />
      </div>
    </Demo>
  );
}

/* ---- The section ------------------------------------------------------------------------------------------------ */

export function AdditionsSection() {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <h2 className="lc-h2">Additions</h2>
        <p className="lc-hint max-w-3xl">
          What the screens asked the kit for once they were built on it. Each card shows one addition as a screen would use
          it; docs/DESIGN.md names the props and classes.
        </p>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <DrivingLines />
        <NonModalCard />
        <FieldEscapeDemo />
        <SlotPosition />
        <DisplayRoles />
        <TileDemo />
        <GlassFade />
        <StaggerOnce />
        <LateTrack />
        <MotionHelpers />
        <ArabicPart />
        <PulseBars />
      </div>
    </div>
  );
}
