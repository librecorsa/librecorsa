"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { useSettingsEnv } from "@/components/settings/env";
import { SettingsCard } from "@/components/settings/fields";
import { assistLevel, autoClutch, autoGearbox, controllerSteerAssist, racingLine, tcAbs } from "@/components/settings/defs";
import { LeadChoice } from "./LeadChoice";

/**
 * First-run setup's assists step: the assist level as the step's picture cards, and under them the aids it sets, the
 * same rows as Settings > Driving
 */
export const AssistsStep: React.FC = () => {
  const { settings } = useSettingsEnv();
  const tx = useTranslations("setup.assists");
  return (
    <div className="flex flex-col gap-3.5">
      <LeadChoice def={assistLevel} />
      <SettingsCard
        title={tx("title")}
        rows={[tcAbs, racingLine, autoGearbox, autoClutch, ...(settings.device === "controller" ? [controllerSteerAssist] : [])]}
      />
    </div>
  );
};
