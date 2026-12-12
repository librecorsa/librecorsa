"use client";

/**
 * Where people press Donate, in the owner's dashboard (/admin): presses per place and what they opened over the
 * dashboard's range, per day, and how many Supporter codes were shown and how many players asked to be named in the
 * credits (cloudflare/api/support.ts, src/lib/support-placements.ts). Payments themselves are on Buy Me a Coffee's
 * dashboard: a press here is interest, not money.
 */
import { useEffect, useState } from "react";
import type { SupportReach } from "../../../cloudflare/api/support";
import { readAdmin } from "./admin-fetch";
import { Card, count, GRID, NOTE, NumberTable, Section, Tile, Tiles } from "./admin-ui";

const PLACES: Record<string, string> = {
  "home-tile": "Home page Donate tile (popup)",
  "support-page": "Support page buttons",
  "title-menu": "Title menu Donate",
  note: "Note after a drive (my line)",
  "support-card": "Support card (results, personal best)",
  "waiting-room": "Online race waiting room",
  "wheel-settings": "Wheel settings (once)",
  "code-panel": "Code beside the popup",
  footer: "Home footer",
  downloads: "Downloads",
  "whats-new": "What’s new",
};
const KINDS: Record<string, string> = { once: "Tip", monthly: "Monthly", page: "Support page", copy: "Code copied" };

export function SupportSection({ adminKey, days }: { adminKey: string; days: number }) {
  const [reach, setReach] = useState<SupportReach | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void readAdmin<SupportReach>(`/admin/support?days=${days}`, adminKey).then((res) => {
      if (!live) return;
      if (res.state === "ok") setReach(res.body);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [adminKey, days]);

  const total = reach?.presses.reduce((n, p) => n + (p.kind === "copy" ? 0 : p.presses), 0) ?? 0;
  return (
    <Section
      id="support"
      title="Support"
      intro="Presses of the game’s own Donate, Support monthly and support page links, by place. Counted only for players who share anonymous usage stats. Payments are on Buy Me a Coffee’s dashboard."
    >
      {!reach ? (
        <p className={NOTE}>{failed ? "The presses couldn’t be read." : "Reading…"}</p>
      ) : !reach.counted ? (
        <p className={NOTE}>Nothing counted yet: the database doesn’t have migration 0016.</p>
      ) : (
        <>
          <Tiles three>
            <Tile label={`Presses in ${reach.days} days`} value={count(total)} />
            <Tile label="Supporter codes shown" value={count(reach.codesMade)} note="First shown in the range" />
            <Tile label="Asked to be named" value={count(reach.credited)} note="All time, in the credits while their badge is on" />
          </Tiles>
          <div className={GRID.cards2}>
            <Card title="By place" aside={`${reach.from} to ${reach.to}`}>
              <NumberTable
                head={["Place", "Opened", "Presses"]}
                rows={reach.presses.map((p) => ({ key: `${p.placement}-${p.kind}`, cells: [PLACES[p.placement] ?? p.placement, KINDS[p.kind] ?? p.kind, count(p.presses)] }))}
                empty="No presses in this range."
              />
            </Card>
            <Card title="By day">
              <NumberTable
                head={["Day", "Presses"]}
                rows={reach.perDay
                  .filter((d) => d.presses > 0)
                  .reverse()
                  .map((d) => ({ key: d.day, cells: [d.day, count(d.presses)] }))}
                empty="No presses in this range."
              />
            </Card>
          </div>
        </>
      )}
    </Section>
  );
}
