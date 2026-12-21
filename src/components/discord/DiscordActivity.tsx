"use client";

import { useEffect, useState } from "react";
import { discordActivity, type ActivityCheck } from "@/lib/discord/activity";

type PanelModule = typeof import("./DiscordActivityPanel");

/**
 * The Discord Activity's test panel, and the Activity's start (Discord's SDK, the address patches). Nothing on any page
 * that isn't this application's Activity frame: the check reads the address only, and the SDK and the panel are a
 * separate download fetched only here. Also on a page with the Activity's host and launch parameters that another
 * site frames, so the panel can say what it saw (the game itself stays behind OfficialSiteGate's card there).
 */
export function DiscordActivity() {
  const [panel, setPanel] = useState<{ Panel: PanelModule["DiscordActivityPanel"]; check: ActivityCheck } | null>(null);

  useEffect(() => {
    const check = discordActivity();
    if (check.kind === "none") return;
    // Refusals from now on, until the SDK's side has loaded and records them itself
    const early: SecurityPolicyViolationEvent[] = [];
    const keep = (e: SecurityPolicyViolationEvent) => void early.push(e);
    document.addEventListener("securitypolicyviolation", keep);
    let live = true;
    import("./DiscordActivityPanel")
      .then((m) => {
        document.removeEventListener("securitypolicyviolation", keep);
        m.startDiscordActivity(check, early);
        if (live) setPanel({ Panel: m.DiscordActivityPanel, check });
      })
      .catch((err) => {
        document.removeEventListener("securitypolicyviolation", keep);
        console.warn("Discord Activity: the panel didn't load", err);
      });
    return () => {
      live = false;
    };
  }, []);

  return panel ? <panel.Panel check={panel.check} /> : null;
}
