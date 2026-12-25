"use client";

import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import { CameraDesk, type DeskHost } from "@/lib/replay/camera-desk";
import { cameraLabel } from "@/lib/replay/camtool/data";
import { MAX_CAMERA_NAME } from "@/lib/replay/camtool/edit";
import type { CamToolCamera } from "@/lib/replay/camtool/types";
import { Badge } from "@/components/ui/Badge";
import { Button, IconButton } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Slider } from "@/components/ui/Slider";
import { TextField } from "@/components/ui/TextField";
import { Toggle } from "@/components/ui/Toggle";
import { Icon } from "@/components/ui/icons/Icon";
import { downloadText } from "./download-text";
import { HUD_GLASS, HUD_LBL } from "./hud-format";

/** The end of a camera's stretch: where the next one comes on air */
const endOf = (cameras: readonly CamToolCamera[], i: number) => (i + 1 < cameras.length ? cameras[i + 1].camera_in : 1);
/** Room either side of the chosen camera's stretch on its own strip (a share of it): its first and last keyframes are there */
const STRIP_ROOM = 0.12;

/** One of a camera's values: its name, the slider, and what it reads */
const Field: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  disabled?: boolean;
  onChange: (v: number) => void;
}> = ({ label, onChange, ...slider }) => (
  <div className="grid grid-cols-[6.5rem_minmax(0,1fr)_3.25rem] items-center gap-2">
    <span className="truncate text-[12px] text-lc-fog">{label}</span>
    <Slider aria-label={label} onChange={onChange} {...slider} hideValue className="pointer-fine:[&>span]:h-7" />
    <span aria-hidden className="lc-data text-end text-[13px]">
      {slider.format(slider.value)}
    </span>
  </div>
);

/** The chosen camera's name, taken when the player is done typing it */
const NameField: React.FC<{ label: string; name: string; placeholder: string; onName: (name: string) => void }> = ({ label, name, placeholder, onName }) => {
  const [typed, setTyped] = useState(name);
  useEffect(() => setTyped(name), [name]);
  return (
    <TextField
      label={label}
      value={typed}
      placeholder={placeholder}
      maxLength={MAX_CAMERA_NAME}
      onChange={setTyped}
      onBlur={() => onName(typed)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onName(typed);
      }}
      className="min-w-0 flex-1"
    />
  );
};

/**
 * The camera desk over a replay: the lap as a strip of trackside cameras, each one's start and keyframes on it, and what
 * the chosen one does. The picture itself is the way to place one: fly there, then pin it.
 */
export const CameraDeskPanel: React.FC<{ host: DeskHost; trackName: string; onClose: () => void }> = ({ host, trackName, onClose }) => {
  const tx = useTranslations("hud.cameraDesk");
  const desk = useMemo(() => new CameraDesk(host), [host]);
  const state = useSyncExternalStore(desk.subscribe, desk.snapshot, desk.snapshot);
  const strip = useRef<HTMLDivElement>(null);
  const stretch = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const stretchHead = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [onAir, setOnAir] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  /** Each press on a slider or the strip is one gesture, so one step back */
  const gesture = useRef(0);

  const { cameras } = state;
  const camera = cameras[state.camera];
  const keyframes = camera?.keyframes ?? [];
  const recording = state.recording !== null;
  // The chosen camera's stretch of the lap on its own strip, with every keyframe it has
  const from = camera?.camera_in ?? 0;
  const to = camera ? endOf(cameras, state.camera) : 1;
  const places = keyframes.map((kf) => kf.keyframe);
  const lo = Math.min(from, ...places);
  const hi = Math.max(to, ...places);
  const room = (hi - lo) * STRIP_ROOM;
  const view = useRef({ at: (lap: number) => lap, lap: (at: number) => at });
  view.current = {
    at: (lap) => ((lap - 1 >= lo - room ? lap - 1 : lap) - lo + room) / (hi - lo + 2 * room),
    lap: (at) => lo - room + at * (hi - lo + 2 * room),
  };

  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      desk.tick();
      const now = host.now();
      if (!now) return;
      if (playhead.current) playhead.current.style.left = `${(now.lap * 100).toFixed(2)}%`;
      if (stretchHead.current) {
        const at = view.current.at(now.lap);
        stretchHead.current.style.left = `${(at * 100).toFixed(2)}%`;
        stretchHead.current.hidden = at < 0 || at > 1;
      }
      setOnAir(now.onAir);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      desk.stopRecording();
    };
  }, [desk, host]);

  const drag = (along: React.RefObject<HTMLDivElement | null>, move: (at: number, gesture: number) => void) => (e: React.PointerEvent<HTMLElement>) => {
    const box = along.current?.getBoundingClientRect();
    if (!box || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const g = ++gesture.current;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => move(Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), g);
    const done = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", done);
      target.removeEventListener("pointercancel", done);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", done);
    target.addEventListener("pointercancel", done);
  };
  const slide = (set: (v: number, gesture: number) => void) => (v: number) => set(v, gesture.current);

  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      desk.open(await file.text());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  const save = () => {
    const text = desk.file();
    if (text) downloadText("replays", text, "application/json", `${trackName.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase()}-cameras.json`);
  };

  const percent = (v: number) => `${Math.round(v * 100)}%`;
  const lens = desk.value("camera_fov");

  return (
    <section
      aria-label={tx("title")}
      onPointerDownCapture={() => gesture.current++}
      onKeyDownCapture={(e) => {
        if (!e.repeat) gesture.current++;
      }}
      className={`lc-ui-zoom pointer-events-auto fixed end-[max(0.75rem,env(safe-area-inset-right))] top-3 z-(--z-lc-overlay) flex max-h-[calc((100dvh-var(--lc-replay-controls,0px))/(var(--lc-ui-zoom)*var(--lc-ui-scale,1))-1.5rem)] w-90 flex-col gap-3 overflow-y-auto rounded-lc-row p-3 text-lc-chalk ${HUD_GLASS}`}
    >
      <header className="flex items-center gap-1.5">
        <Icon name="camera" size="sm" />
        <h2 className="lc-disp m-0 min-w-0 flex-1 truncate text-[17px]">{tx("title")}</h2>
        {state.own ? <Badge>{tx("yours")}</Badge> : null}
        <IconButton aria-label={tx("undo")} icon={<Icon name="reset" />} size="sm" disabled={!state.canUndo} onClick={() => desk.undo()} />
        <IconButton aria-label={tx("redo")} icon={<Icon name="refresh" />} size="sm" disabled={!state.canRedo} onClick={() => desk.redo()} />
        <IconButton aria-label={tx("close")} icon={<Icon name="close" />} size="sm" variant="ghost" onClick={onClose} />
      </header>

      <div ref={strip} dir="ltr" className="relative h-9 shrink-0 select-none">
        <div role="listbox" aria-label={tx("lap")} className="absolute inset-0">
          {cameras.map((c, i) => {
            const share = Math.max(0, endOf(cameras, i) - c.camera_in);
            const on = i === state.camera;
            return (
              <button
                key={c.id ?? i}
                type="button"
                role="option"
                aria-selected={on}
                title={cameraLabel(c, i)}
                aria-label={cameraLabel(c, i)}
                onClick={() => desk.select(i)}
                className={`absolute inset-y-0 cursor-pointer overflow-hidden border-e border-lc-void px-1 text-start ${
                  on ? "bg-lc-volt text-lc-void" : i % 2 ? "bg-lc-titanium text-lc-fog hover:text-lc-chalk" : "bg-lc-carbon text-lc-fog hover:text-lc-chalk"
                }`}
                style={{ left: `${c.camera_in * 100}%`, width: `${share * 100}%` }}
              >
                <span className="lc-mono text-[10px] font-semibold">{share > 0.045 ? i + 1 : ""}</span>
                {onAir !== null && onAir === c.id ? <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-lc-loss" /> : null}
              </button>
            );
          })}
        </div>
        {camera ? (
          <span
            aria-hidden
            onPointerDown={drag(strip, (at, g) => desk.moveStart(at, g))}
            className="absolute inset-y-0 w-3 -translate-x-1/2 cursor-ew-resize touch-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-lc-chalk"
            style={{ left: `${camera.camera_in * 100}%` }}
          />
        ) : null}
        <div ref={playhead} aria-hidden className="pointer-events-none absolute -inset-y-1 w-px bg-lc-chalk" />
      </div>

      {camera ? (
        <div ref={stretch} dir="ltr" className="relative h-7 shrink-0 select-none border border-lc-line bg-lc-well">
          <span aria-hidden className="absolute inset-y-0 bg-lc-volt/16" style={{ left: `${view.current.at(from) * 100}%`, width: `${(view.current.at(to - 1e-9) - view.current.at(from)) * 100}%` }} />
          {keyframes.map((kf, i) => (
            <button
              key={`${i}-${keyframes.length}`}
              type="button"
              aria-label={tx("keyframe", { number: i + 1 })}
              aria-pressed={i === state.keyframe}
              title={tx("keyframe", { number: i + 1 })}
              onPointerDown={(e) => {
                desk.selectKeyframe(i, false);
                drag(stretch, (at, g) => desk.moveKeyframe(view.current.lap(at), g))(e);
              }}
              onClick={() => desk.selectKeyframe(i)}
              className={`absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-pointer touch-none border ${
                i === state.keyframe ? "border-lc-volt bg-lc-volt" : "border-lc-fog bg-lc-void hover:border-lc-chalk"
              }`}
              style={{ left: `${view.current.at(kf.keyframe) * 100}%` }}
            />
          ))}
          <div ref={stretchHead} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-lc-chalk" />
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        <Button variant="primary" size="xs" icon={<Icon name="add" />} disabled={recording} title={tx("newCameraTitle")} onClick={() => desk.newCamera()}>
          {tx("newCamera")}
        </Button>
        <Button variant="secondary" size="xs" icon={<Icon name="move" />} title={tx("flyTitle")} onClick={() => desk.fly()}>
          {tx("fly")}
        </Button>
      </div>

      {camera ? (
        <div className="flex flex-col gap-2 border-t border-lc-line pt-3">
          <div className="flex items-end gap-1.5">
            <NameField key={camera.id} label={tx("name")} name={camera.name ?? ""} placeholder={cameraLabel(camera, state.camera)} onName={(v) => desk.rename(v)} />
            <IconButton aria-label={tx("deleteCamera")} icon={<Icon name="delete" />} size="sm" disabled={cameras.length <= 1 || recording} onClick={() => desk.deleteCamera()} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button variant="secondary" size="xs" icon={<Icon name="check" />} title={tx("pinTitle")} disabled={recording} onClick={() => desk.pinView()}>
              {tx("pin")}
            </Button>
            <Button variant="ghost" size="xs" icon={<Icon name="remove" />} disabled={keyframes.length <= 1 || recording} onClick={() => desk.deleteKeyframe()}>
              {tx("deleteKeyframe")}
            </Button>
          </div>
          <Field label={tx("lens")} value={lens ?? 30} min={3} max={90} step={0.5} format={(v) => `${v.toFixed(1)}°`} disabled={lens === null} onChange={slide((v, g) => desk.set("camera_fov", v, g))} />
          <Field label={tx("follow")} value={desk.value("tracking_strength_heading") ?? 0} min={0} max={1} step={0.05} format={percent} onChange={slide((v, g) => desk.setFollow(v, g))} />
          <Field label={tx("lead")} value={-(desk.value("tracking_offset") ?? 0)} min={-1} max={1} step={0.02} format={(v) => v.toFixed(2)} onChange={slide((v, g) => desk.set("tracking_offset", -v, g))} />
          <Field label={tx("shake")} value={desk.value("camera_shake_strength") ?? 0} min={0} max={2} step={0.05} format={percent} onChange={slide((v, g) => desk.set("camera_shake_strength", v, g))} />
          <Field label={tx("drift")} value={desk.value("camera_offset_shake_strength") ?? 0} min={0} max={2} step={0.05} format={percent} onChange={slide((v, g) => desk.set("camera_offset_shake_strength", v, g))} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-lc-fog">{tx("pitOnly")}</span>
            <Toggle aria-label={tx("pitOnly")} checked={camera.camera_pit === true} onChange={(on) => desk.setPit(on)} />
          </div>

          <div className="flex flex-col gap-2 border-t border-lc-line pt-2.5">
            <span className={HUD_LBL}>{tx("path")}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {recording ? (
                <Button variant="danger" size="xs" icon={<Icon name="pause" />} onClick={() => desk.stopRecording()}>
                  {tx("stopPath", { points: state.recording ?? 0 })}
                </Button>
              ) : (
                <Button variant="secondary" size="xs" icon={<Icon name="move" />} title={tx("recordPathTitle")} onClick={() => desk.startRecording()}>
                  {tx("recordPath")}
                </Button>
              )}
              {desk.hasPath && !recording ? (
                <Button variant="ghost" size="xs" icon={<Icon name="delete" />} onClick={() => desk.removePath()}>
                  {tx("removePath")}
                </Button>
              ) : null}
            </div>
            {desk.hasPath ? (
              <>
                <Field label={tx("pathStrength")} value={desk.value("spline_affect_loc_xy") ?? 0} min={0} max={1} step={0.05} format={percent} onChange={slide((v, g) => desk.setPathStrength(v, g))} />
                <Field label={tx("pathSpeed")} value={desk.value("spline_speed") ?? 1} min={0} max={2} step={0.05} format={percent} onChange={slide((v, g) => desk.set("spline_speed", v, g))} />
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="m-0 text-[12px] text-lc-fog">{tx("empty")}</p>
      )}

      <footer className="flex flex-wrap items-center gap-1.5 border-t border-lc-line pt-3">
        <Button variant="secondary" size="xs" title={tx("openTitle")} onClick={() => fileInput.current?.click()}>
          {tx("open")}
        </Button>
        <Button variant="secondary" size="xs" icon={<Icon name="download" />} title={tx("saveTitle")} onClick={save}>
          {tx("save")}
        </Button>
        {state.own ? (
          <Button variant="ghost" size="xs" onClick={() => setAsking(true)}>
            {tx("reset")}
          </Button>
        ) : null}
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={(e) => {
            void open(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        {failed ? (
          <p role="alert" className="m-0 w-full text-[12px] text-lc-caution">
            {tx("openFailed")}
          </p>
        ) : null}
      </footer>

      <ConfirmDialog
        open={asking}
        title={tx("resetTitle")}
        confirmLabel={tx("reset")}
        onConfirm={() => {
          setAsking(false);
          desk.reset();
        }}
        onCancel={() => setAsking(false)}
      >
        {tx("resetText")}
      </ConfirmDialog>
    </section>
  );
};
