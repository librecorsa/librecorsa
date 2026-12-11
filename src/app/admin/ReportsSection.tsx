"use client";

/**
 * Players' reports of other drivers in online races, in the owner's dashboard (/admin): the reason and note, the
 * minute of cars around the reporter, race control's own incidents with the accused in that race, and the decision:
 * dismiss, or act (a safety rating penalty for a proven name in an open race, and/or a bar from the boards and races).
 */
import { useCallback, useEffect, useState } from "react";
import { Button, Segmented } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import type { AdminReport } from "../../../cloudflare/api/reports";
import { readAdmin, sendAdmin } from "./admin-fetch";
import { Card, NOTE, Section } from "./admin-ui";
import { ClipViewer, type ClipCar } from "./ClipViewer";

const CAR_COLORS = ["#ffd166", "#ff6b6b", "#4cc9f0", "#c3a6ff", "#8ce99a", "#ffa94d"];
const REASONS: Record<string, string> = {
  punt: "Hit them from behind",
  collision: "Caused a collision",
  blocking: "Blocking or weaving",
  brake_test: "Brake-tested them",
  wrong_way: "Drove the wrong way",
  other: "Something else",
};
type Penalty = "0" | "5" | "10" | "20";
type RestoreSr = "0" | "5" | "10" | "15";
type ReversePenalty = "0" | "5" | "10";

interface ReportDetail extends AdminReport {
  clip: { cars: { id: string; label: string; samples: number[][] }[]; outline?: number[][][] } | null;
  incidents: { n: number; kind: string; at_s: number; car_a: string; car_b: string | null; fault: string | null; calls: string }[];
}

const when = (ms: number) => new Date(ms).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

export function ReportsSection({ adminKey }: { adminKey: string }) {
  const [status, setStatus] = useState<"open" | "all">("open");
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [ready, setReady] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReportDetail | null>(null);
  const [penalty, setPenalty] = useState<Penalty>("10");
  const [restoreSr, setRestoreSr] = useState<RestoreSr>("0");
  const [reversePenalty, setReversePenalty] = useState<ReversePenalty>("0");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(
    () =>
      readAdmin<{ ready: boolean; reports: AdminReport[] }>(`/admin/reports?status=${status}`, adminKey).then((res) => {
        if (res.state === "ok") {
          setReports(res.body.reports);
          setReady(res.body.ready);
        }
      }),
    [adminKey, status],
  );
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    setMessage(null);
    setRestoreSr("0");
    setReversePenalty("0");
    if (!selected) return setDetail(null);
    let alive = true;
    void readAdmin<{ report: ReportDetail }>(`/admin/reports/${selected}`, adminKey).then((res) => {
      if (alive && res.state === "ok") setDetail(res.body.report);
    });
    return () => {
      alive = false;
    };
  }, [selected, adminKey]);

  const decide = async (next: "dismissed" | "actioned" | "open") => {
    if (!detail || busy) return;
    setBusy(true);
    const restore = next === "actioned" && detail.raceKind === "open" ? Number(restoreSr) : 0;
    const reverse = next === "actioned" && detail.raceKind === "open" ? Number(reversePenalty) : 0;
    const res = await sendAdmin<{ ok: boolean; applied: boolean; restored?: boolean; penaltyReversed?: boolean }>(`/admin/reports/${detail.id}`, adminKey, {
      method: "POST",
      body: {
        status: next,
        srPenalty: next === "actioned" ? Number(penalty) : 0,
        ...(restore > 0 ? { restoreReporterSr: restore } : {}),
        ...(reverse > 0 ? { reversePenaltyS: reverse } : {}),
      },
    });
    setBusy(false);
    if (res.state === "ok") {
      const notes: string[] = [];
      if (next === "actioned" && Number(penalty) > 0) {
        notes.push(
          res.body.applied
            ? `${penalty} off ${detail.accused.name}'s safety rating`
            : "accused rating unchanged (name wasn't proven in an open race)",
        );
      }
      if (res.body.restored) notes.push(`+${restore} SR restored to ${detail.reporter.name}`);
      if (res.body.penaltyReversed) notes.push(`−${reverse} s penalty reversed for ${detail.reporter.name}`);
      setMessage(notes.length > 0 ? `Done: ${notes.join("; ")}.` : `Marked ${next}.`);
      setDetail({ ...detail, status: next });
      void load();
    } else setMessage("That didn't go through.");
  };

  const bar = async () => {
    if (!detail || busy) return;
    setBusy(true);
    const res = await sendAdmin(`/admin/bans/${encodeURIComponent(detail.accused.name)}`, adminKey, { method: "POST", body: { reason: `Report ${detail.id}: ${REASONS[detail.reason] ?? detail.reason}` } });
    setBusy(false);
    setMessage(res.state === "ok" ? `${detail.accused.name} is barred from the boards and the open races.` : "The bar didn't go through.");
  };

  const cars: ClipCar[] = (detail?.clip?.cars ?? []).map((c, i) => ({ id: c.id, label: c.label, color: CAR_COLORS[i % CAR_COLORS.length], samples: c.samples }));

  return (
    <Section id="reports" title="Reports" intro="Players' reports of other drivers in online races, each with a minute of the cars around the reporter. Kept 30 days.">
      {!ready ? <p className={NOTE}>Reports show once the database has migration 0013.</p> : null}
      {ready ? (
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <Card
            title="Reports"
            aside={<Segmented aria-label="Which reports" size="sm" value={status} onChange={setStatus} options={[{ id: "open", label: "Open" }, { id: "all", label: "All" }]} />}
          >
            {!reports || reports.length === 0 ? (
              <p className={NOTE}>{reports ? "No reports." : "Loading…"}</p>
            ) : (
              <ul className="m-0 flex max-h-[560px] list-none flex-col divide-y divide-white/5 overflow-y-auto p-0">
                {reports.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(r.id)}
                      className={`flex w-full flex-col items-start gap-0.5 px-1 py-2 text-left ${selected === r.id ? "bg-white/5" : "hover:bg-white/[0.03]"}`}
                    >
                      <span className="text-[13px] font-semibold text-lc-chalk">
                        {r.accused.code} {r.accused.name} · {REASONS[r.reason] ?? r.reason}
                      </span>
                      <span className="lc-hint">
                        by {r.reporter.name} · {r.raceKind === "open" ? "open race" : "room"} · {when(r.createdMs)}
                        {r.status !== "open" ? ` · ${r.status}` : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title={detail ? `${detail.accused.code} ${detail.accused.name}` : "Report"} aside={detail ? `${detail.raceId}${detail.trackId ? ` · ${detail.trackId}` : ""}` : undefined}>
            {!detail ? (
              <p className={NOTE}>Pick a report.</p>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="lc-body m-0">
                  <strong>{REASONS[detail.reason] ?? detail.reason}</strong>, reported by {detail.reporter.code} {detail.reporter.name}
                  {detail.atS !== null ? ` at ${detail.atS.toFixed(1)} s` : " (the last minute of their race)"}.
                  {detail.text ? ` "${detail.text}"` : ""}
                </p>
                {cars.length > 0 ? <ClipViewer cars={cars} outline={detail.clip?.outline} /> : <p className={NOTE}>The clip is gone or empty.</p>}
                {detail.incidents.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="lc-field-label">Race control in that race</span>
                    {detail.incidents.map((i) => (
                      <span key={i.n} className="lc-hint">
                        {i.at_s.toFixed(1)} s · {i.kind} · {i.car_a}
                        {i.car_b ? ` / ${i.car_b}` : ""} · {i.fault ? `fault ${i.fault}` : "no fault"}
                      </span>
                    ))}
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  <Segmented aria-label="Safety rating penalty" size="sm" value={penalty} onChange={setPenalty} options={[{ id: "0", label: "No rating" }, { id: "5", label: "−5" }, { id: "10", label: "−10" }, { id: "20", label: "−20" }]} />
                  {detail.raceKind === "open" ? (
                    <>
                      <Segmented
                        aria-label="Restore reporter safety rating"
                        size="sm"
                        value={restoreSr}
                        onChange={setRestoreSr}
                        options={[{ id: "0", label: "No restore" }, { id: "5", label: "+5 SR" }, { id: "10", label: "+10 SR" }, { id: "15", label: "+15 SR" }]}
                      />
                      <Segmented
                        aria-label="Reverse reporter time penalty"
                        size="sm"
                        value={reversePenalty}
                        onChange={setReversePenalty}
                        options={[{ id: "0", label: "Keep penalty" }, { id: "5", label: "−5 s" }, { id: "10", label: "−10 s" }]}
                      />
                    </>
                  ) : null}
                  <Button size="sm" variant="primary" icon={<Icon name="success" />} disabled={busy} onClick={() => void decide("actioned")}>
                    Act on it
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void decide("dismissed")}>
                    Dismiss
                  </Button>
                  {detail.status !== "open" ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide("open")}>
                      Reopen
                    </Button>
                  ) : null}
                  {detail.raceKind === "open" ? (
                    <Button size="sm" variant="ghost" icon={<Icon name="warning" />} disabled={busy} onClick={() => void bar()}>
                      Bar {detail.accused.name}
                    </Button>
                  ) : null}
                </div>
                {detail.raceKind !== "open" ? <p className="lc-hint m-0">A room's names aren't proven: barring this one could bar whoever owns it.</p> : null}
                {message ? <p className="lc-hint m-0">{message}</p> : null}
              </div>
            )}
          </Card>
        </div>
      ) : null}
    </Section>
  );
}
