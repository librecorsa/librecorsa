"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { SelectBase, type SelectOption, type SelectProps } from "./SelectBase";

export type { SelectOption, SelectProps };

/**
 * A row control showing the current value and a chevron. It opens a list in a popover (a portal, so no card clips
 * it): up / down or the D-pad move, Enter / A chooses, Esc / B closes without changing, and the focus goes back to the
 * control. The open list runs its own navigation, so the screen below takes no input meanwhile.
 */
export function Select<T extends string>(props: SelectProps<T>) {
  const tx = useTranslations("common.select");
  return (
    <SelectBase
      {...props}
      placeholder={props.placeholder ?? tx("placeholder")}
      formatAriaLabel={(label, value) => tx("labelValue", { label, value })}
    />
  );
}
