"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import type { NowPlaying } from "@/lib/audio/bgm-controller";
import { IconButton } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";

export interface TitleMusicProps {
  nowPlaying: NowPlaying | null;
  musicMuted: boolean;
  onSkip?: () => void;
  onToggleMute: () => void;
  /** Settings > Audio > Mute: the whole game is silent, whatever the music does */
  muted?: boolean;
  /** Turns the game's sound back on */
  onUnmute?: () => void;
}

/**
 * The title screen's music, at the right of its footer: the track playing (title, composer), the skip, and the music's
 * own switch (every other sound plays on). Hidden until there is a track, or while the music is switched off. While the
 * whole game is muted it says that instead, with the switch that brings the sound back: a track named beside a speaker
 * would say there is sound.
 */
export function TitleMusic({ nowPlaying, musicMuted, onSkip, onToggleMute, muted, onUnmute }: TitleMusicProps) {
  const tx = useTranslations("menu.music");
  const tm = useTranslations("common.mute");
  const silent = muted === true && onUnmute !== undefined;
  if (!nowPlaying && !musicMuted && !silent) return null;
  // The one switch, so the cursor stays on it as the sound comes back
  const turnOn = silent ? tm("turnOn") : tx("turnOn");
  const off = silent || musicMuted;
  return (
    <div className="flex min-w-0 items-center gap-1" data-nav-zone="music" role="group" aria-label={silent ? tm("muted") : tx("group")}>
      {silent ? null : (
        <span aria-hidden className="me-1 inline-flex shrink-0 text-lc-slate">
          <Icon name="music" size="sm" />
        </span>
      )}
      <span className="me-1.5 flex min-w-0 max-w-[340px] items-baseline gap-2 text-lc-ui-sm leading-snug" aria-live="polite">
        {silent ? (
          <span className="font-semibold text-lc-fog">{tm("muted")}</span>
        ) : musicMuted || !nowPlaying ? (
          <span className="text-lc-slate">{tx("off")}</span>
        ) : (
          <>
            <span className="truncate font-semibold text-lc-fog" title={`${nowPlaying.title}, ${nowPlaying.composer}`}>
              {nowPlaying.title}
            </span>
            <span className="shrink-0 text-lc-slate max-sm:hidden">{nowPlaying.composer}</span>
          </>
        )}
      </span>
      {onSkip && nowPlaying && !off ? (
        <IconButton size="sm" aria-label={tx("next")} title={tx("next")} icon={<Icon name="skip" />} onClick={onSkip} />
      ) : null}
      <IconButton
        size="sm"
        aria-label={off ? turnOn : tx("turnOff")}
        aria-pressed={off}
        title={silent ? turnOn : musicMuted ? tx("titleOn") : tx("titleOff")}
        icon={<Icon name={off ? "mute" : "volume"} />}
        onClick={silent ? onUnmute : onToggleMute}
      />
    </div>
  );
}
