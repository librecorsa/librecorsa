"use client";

import React, { useState } from "react";
import { Badge } from "@/components/ui/Badge";
import {
  Button,
  Card,
  IconButton,
  MedalBadge,
  NavList,
  OptionTile,
  OptionTileGroup,
  Segmented,
  SettingRow,
  Sheet,
  Stepper,
  Tabs,
  TextField,
  Toggle,
  Well,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { KeyCap } from "@/components/ui/prompts/KeyCap";
import { HeroAction, RailRow } from "@/components/menu/menu-shell";

/** One group of the kit: a plain heading and one caption */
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

const SEG = [
  { id: "low", label: "Low" },
  { id: "mid", label: "Mid" },
  { id: "high", label: "High" },
] as const;

const TABS = [
  { id: "car", label: "Car" },
  { id: "tyres", label: "Tyres" },
  { id: "fuel", label: "Fuel" },
] as const;

const NAV = [
  { id: "display", label: "Display", icon: <Icon name="display" /> },
  { id: "audio", label: "Audio", icon: <Icon name="audio" />, count: 2, countLabel: "2 changed" },
  { id: "controls", label: "Controls", icon: <Icon name="controls" /> },
] as const;

/** Every part under the forced cursor; `id` keeps the copies' nav zones and rail ids apart */
function Specimen({ id }: { id: string }) {
  const [seg, setSeg] = useState<(typeof SEG)[number]["id"]>("mid");
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("car");
  const [nav, setNav] = useState<(typeof NAV)[number]["id"]>("display");
  const [tile, setTile] = useState("race");
  const [on, setOn] = useState(true);
  const [laps, setLaps] = useState(12);
  const [name, setName] = useState("Alex Rivera");
  return (
    <div className="min-w-0">
      <Sheet className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="primary" forceCursor>
            Drive
          </Button>
          <Button forceCursor>Garage</Button>
          <Button>Rest</Button>
          <IconButton aria-label="Settings" icon={<Icon name="settings" />} forceCursor />
        </div>
        <Segmented aria-label="Detail" options={SEG} value={seg} onChange={setSeg} forceCursorOn="high" fill />
        <Tabs aria-label="Setup" tabs={TABS} value={tab} onChange={setTab} forceCursorOn="tyres" size="sm" fill />
        <Card title="Setting rows" bodyClassName="gap-1">
          <SettingRow label="Mirrors" forceCursor changed>
            <Toggle checked={on} onChange={setOn} />
          </SettingRow>
          <SettingRow label="Laps">
            <Stepper value={laps} onChange={setLaps} min={1} max={50} forceCursor />
          </SettingRow>
        </Card>
        <NavList aria-label="Categories" items={NAV} value={nav} onChange={setNav} forceCursorOn="audio" navZone={`gallery-${id}`} />
        <OptionTileGroup columns={2} aria-label="Session">
          <OptionTile checked={tile === "race"} onSelect={() => setTile("race")} title="Race" description="A grid and a finish" />
          <OptionTile checked={tile === "practice"} onSelect={() => setTile("practice")} title="Practice" description="Lap alone" forceCursor />
        </OptionTileGroup>
        <TextField label="Driver name" value={name} onChange={setName} forceCursor />
        <div className="flex flex-col gap-1">
          <HeroAction id={`gallery-drive-${id}`} label="Drive" detail="Spa, GT3, dusk" size="slim" onClick={() => undefined} forceCursor sound="start" />
          <RailRow id={`gallery-race-${id}`} label="Race AI" icon="race" forceCursor />
          <RailRow id={`gallery-mp-${id}`} label="Multiplayer" icon="multiplayer" chosen />
          <div className="flex flex-wrap gap-1">
            <RailRow id={`gallery-credits-${id}`} label="Credits" icon="credits" size="sm" forceCursor />
            <RailRow id={`gallery-press-${id}`} label="Press" icon="press" size="sm" />
          </div>
        </div>
        <Well className="flex flex-wrap items-center gap-2 p-3">
          <Badge tone="player" variant="solid">
            You
          </Badge>
          <Badge tone="best">Best</Badge>
          <Badge tone="warn" variant="outline">
            Wet
          </Badge>
          <KeyCap>Esc</KeyCap>
          <KeyCap arrow="left" />
          <MedalBadge place={1} size="sm" />
          <MedalBadge place={2} size="sm" />
          <MedalBadge place={3} size="sm" />
        </Well>
      </Sheet>
    </div>
  );
}

/** Every part under the cursor, left to right and right to left, so the ring can be checked whole on each */
export function ShapesSection() {
  return (
    <Group
      title="The cursor on every part"
      caption={
        <>
          Every part here wears the forced cursor: the volt fill, edge and halo must stay whole and follow the part&apos;s
          corners, in both reading directions. The second copy is in Arabic order: the chosen marker, the bar on the
          current category and the switch&apos;s knob turn round with it.
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Specimen id="ltr" />
        <div dir="rtl" className="min-w-0">
          <Specimen id="rtl" />
        </div>
      </div>
    </Group>
  );
}
