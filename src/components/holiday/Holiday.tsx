"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { IconButton } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { cx } from "@/components/ui/styles";
import { turnOffHoliday, useHoliday } from "@/lib/holiday";
import styles from "./Holiday.module.css";

/** A string of lights along an edge of the nearest positioned box (`className` places it); nothing out of season */
export const HolidayLights: React.FC<{ className?: string }> = ({ className }) => {
  if (!useHoliday()) return null;
  return (
    <div aria-hidden className={cx(styles.lights, className)}>
      <span className={styles.wire} />
      <span className={styles.lamp} />
      <span className={styles.lamp} />
      <span className={styles.lamp} />
      <span className={styles.lamp} />
      <span className={styles.lamp} />
    </div>
  );
};

/** Light snow over a picture, behind whatever is written on it; nothing out of season */
export const HolidaySnow: React.FC = () => {
  if (!useHoliday()) return null;
  return (
    <span aria-hidden className={styles.snow}>
      <span className={cx(styles.flakes, styles.far)} />
      <span className={cx(styles.flakes, styles.mid)} />
      <span className={cx(styles.flakes, styles.near)} />
    </span>
  );
};

/** The day's greeting, with the button that turns the decorations off for the season; nothing out of season */
export const HolidayGreeting: React.FC<{ className?: string }> = ({ className }) => {
  const greeting = useHoliday();
  const tx = useTranslations("common.holiday");
  if (!greeting) return null;
  return (
    <div className={cx(styles.greeting, className)}>
      <span className="lc-title text-lc-tile">{tx(greeting)}</span>
      <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tx("turnOff")} title={tx("turnOff")} onClick={turnOffHoliday} />
    </div>
  );
};
