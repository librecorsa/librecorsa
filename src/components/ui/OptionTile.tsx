"use client";

import React from "react";
import { focusOnHover } from "@/components/menu/focus-hover";
import { Icon } from "./icons/Icon";
import { CHOSEN_TILE, CURSOR_TILE, cx, DISABLED, IDLE_TILE, MOTION, TILE_PRESS } from "./styles";
import { useChangedSinceMount } from "./use-changed";

export interface OptionTileGroupProps {
  /** Accessible name of the group (a row or card heading names it on screen) */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /** Columns from `sm` up (one column on phones); default 3 */
  columns?: 2 | 3 | 4 | 5;
  children: React.ReactNode;
  className?: string;
}

const COLUMNS = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4", 5: "sm:grid-cols-2 lg:grid-cols-5" } as const;

/** The radio group around a set of `OptionTile`s, laid out as a grid */
export function OptionTileGroup({ columns = 3, children, className, ...aria }: OptionTileGroupProps) {
  return (
    <div role="radiogroup" {...aria} className={cx("grid grid-cols-1 gap-2", COLUMNS[columns], className)}>
      {children}
    </div>
  );
}

export interface OptionTileProps {
  checked: boolean;
  onSelect: () => void;
  title: React.ReactNode;
  /** One line under the title */
  description?: React.ReactNode;
  /** A picture or diagram above the title */
  media?: React.ReactNode;
  /**
   * A picture edge to edge over the tile's top (a choice card, as the race cards on Multiplayer): it fills its frame, so
   * give it `size-full`. On a phone it stands at the tile's start instead, beside the words. Takes the place of `media`
   */
  picture?: React.ReactNode;
  /** With a picture: `sm` for many tiles side by side (the hours of the day), `lg` for a screen's one choice */
  pictureSize?: keyof typeof PICTURE;
  /** With a picture: over its top-start corner, a state badge ("Connected") */
  overlay?: React.ReactNode;
  /** With a picture: what the choice brings, under a hairline at the tile's foot. Not on a phone, where the row is short */
  foot?: React.ReactNode;
  disabled?: boolean;
  forceCursor?: boolean;
  /** Where a controller lands when it enters the group */
  navDefault?: boolean;
  /** A click on the chosen tile calls `onSelect` again (a preset tile that puts its values back) */
  reselect?: boolean;
  className?: string;
}

/** A picture's height, and its width once it stands beside the words on a phone */
const PICTURE = {
  sm: "h-14 phone:w-20",
  md: "h-28 phone:w-24",
  lg: "h-44 phone:w-28 phone:short:w-20",
} as const;

/**
 * A choice tile: title, one line of description, an optional picture. Chosen is the 1.5 px white edge with a check,
 * the cursor the volt edge and halo. The D-pad moves the cursor between tiles; Enter / A or a click chooses. A press
 * sinks it a touch; the check of a new choice springs in.
 */
export function OptionTile({
  checked,
  onSelect,
  title,
  description,
  media,
  picture,
  pictureSize = "md",
  overlay,
  foot,
  disabled,
  forceCursor,
  navDefault,
  reselect,
  className,
}: OptionTileProps) {
  const picked = useChangedSinceMount(checked);
  const words = (
    <>
      <span className="flex w-full items-start justify-between gap-2">
        <span
          className={cx(
            "min-w-0 wrap-break-word",
            picture && pictureSize !== "sm" ? "lc-title text-lc-tile phone:text-lc-row-lg" : "text-[15px] leading-tight font-semibold",
            checked ? "text-lc-chalk" : "text-lc-fog",
          )}
        >
          {title}
        </span>
        {checked ? <Icon name="success" className={cx("mt-px shrink-0 text-lc-chalk", picked ? "lc-pop-spring" : undefined)} /> : null}
      </span>
      {description ? (
        <span className={cx("line-clamp-2 text-lc-caption leading-[1.4]", checked ? "text-lc-fog" : "text-lc-slate")}>
          {description}
        </span>
      ) : null}
    </>
  );
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      data-cursor={forceCursor ? "" : undefined}
      data-own-ring=""
      data-nav-default={navDefault ? "" : undefined}
      onPointerEnter={focusOnHover}
      onClick={() => {
        if (!disabled && (reselect || !checked)) onSelect();
      }}
      className={cx(
        "group relative flex min-h-14 min-w-0 cursor-pointer flex-col items-start rounded-lc-tile border-[1.5px] text-start",
        picture ? "bg-lc-carbon/82 phone:flex-row phone:items-stretch" : "gap-1 p-3",
        "active:bg-white/2",
        TILE_PRESS,
        MOTION,
        DISABLED,
        checked ? CHOSEN_TILE : IDLE_TILE,
        CURSOR_TILE,
        className,
      )}
    >
      {picture ? (
        <>
          <span className={cx("relative block w-full shrink-0 overflow-hidden rounded-t-[8.5px] phone:h-auto phone:rounded-s-[8.5px] phone:rounded-e-none", PICTURE[pictureSize])}>
            <span aria-hidden className="absolute inset-0 block">
              {picture}
            </span>
            {overlay ? <span className="absolute start-2.5 top-2.5 phone:hidden">{overlay}</span> : null}
          </span>
          <span className={cx("flex w-full min-w-0 flex-1 flex-col gap-1 phone:justify-center phone:p-3", pictureSize === "sm" ? "px-2.5 py-2" : "p-3.5")}>
            {words}
            {foot ? <span className="mt-2 block w-full border-t border-lc-line pt-3 phone:hidden">{foot}</span> : null}
          </span>
          {/* The cursor's inner edge again, over the picture that covers the tile's own */}
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[8.5px] group-focus:inset-ring group-focus:inset-ring-lc-volt group-data-cursor:inset-ring group-data-cursor:inset-ring-lc-volt"
          />
        </>
      ) : (
        <>
          {media ? <span className="mb-1.5 block w-full overflow-hidden rounded-lc-nub">{media}</span> : null}
          {words}
        </>
      )}
    </button>
  );
}
