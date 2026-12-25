"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { MusicPool } from "@/lib/audio/music-catalog";
import { drsBeeps, drsCloseCue, kerbVolume, masterVolume, menuMusic, musicOn, musicTrackRows, mute, raceMusic, raceMusicOn, replayMusic, shiftBeep, spotterOn, spotterRadio, spotterVoice, spotterVolume, uiSoundOn, uiSoundSet, uiSoundVolume } from "../defs";
import { Disclosure } from "@/components/ui";
import { SettingsCard } from "../fields";

/** The pools listed track by track (the pre-race show's cue has the show's own switch in Display) */
type ListedPool = Exclude<MusicPool, "show">;
const POOLS: readonly ListedPool[] = ["menu", "race", "results"];
const TRACK_ROWS = Object.fromEntries(POOLS.map((p) => [p, musicTrackRows(p)])) as Record<ListedPool, ReturnType<typeof musicTrackRows>>;
const POOL_TITLE = { menu: "menuTracks", race: "raceTracks", results: "resultsTracks" } as const satisfies Record<ListedPool, string>;

export const VOLUME_ROWS = [masterVolume, mute, kerbVolume];
export const UI_AUDIO_ROWS = [uiSoundOn, uiSoundSet, uiSoundVolume];
export const SPOTTER_ROWS = [spotterOn, spotterVolume, spotterVoice, spotterRadio];
export const CUE_ROWS = [drsBeeps, drsCloseCue, shiftBeep];
export const MUSIC_ROWS = [musicOn, menuMusic, raceMusicOn, raceMusic, replayMusic];

export function SoundTab() {
  const tx = useTranslations("settings.audio");
  return (
    <>
      <SettingsCard title={tx("sound")} rows={VOLUME_ROWS} first />
      <SettingsCard title={tx("interfaceSound")} rows={UI_AUDIO_ROWS} />
    </>
  );
}

export function CuesTab() {
  const tx = useTranslations("settings.audio");
  return (
    <>
      <SettingsCard title={spotterOn.label} rows={SPOTTER_ROWS} first />
      <SettingsCard title={tx("cockpitCues")} rows={CUE_ROWS} />
    </>
  );
}

export function MusicTab() {
  const tx = useTranslations("settings.audio");
  return (
    <>
      <SettingsCard title={tx("music")} description={tx("musicSource")} rows={MUSIC_ROWS} first />
      {POOLS.map((pool) => {
        const title = tx(POOL_TITLE[pool]);
        return (
          <Disclosure key={pool} moreLabel={title} lessLabel={title} count={TRACK_ROWS[pool].length}>
            <SettingsCard title={title} rows={TRACK_ROWS[pool]} />
          </Disclosure>
        );
      })}
    </>
  );
}
