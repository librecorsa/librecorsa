"use client";

import React from "react";
import { OptionTile, OptionTileGroup } from "@/components/ui";
import { useSettingsEnv } from "@/components/settings/env";
import type { ChoiceDef } from "@/components/settings/fields";

/**
 * A setup step's one question, over the step's other rows: a settings choice as big picture cards, on the screen itself
 * and not in a card. The same definition Settings draws as a row, so the two never differ.
 */
export function LeadChoice({ def }: { def: ChoiceDef }) {
  const env = useSettingsEnv();
  const value = def.read(env);
  const off = def.off?.(env) ?? null;
  const options = typeof def.options === "function" ? def.options(env) : def.options;
  return (
    <OptionTileGroup aria-label={def.label} columns={3} className="gap-3.5 phone:gap-2">
      {options.map((o) => (
        <OptionTile
          key={o.id}
          checked={o.id === value}
          onSelect={() => def.write(env, o.id)}
          title={o.label}
          description={o.detail}
          picture={def.picture?.(o.id)}
          pictureSize="lg"
          disabled={off !== null || o.disabled}
          navDefault={o.id === value}
        />
      ))}
    </OptionTileGroup>
  );
}
