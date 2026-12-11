"use client";

/**
 * League standings (/leagues): a championship worked out in the browser from the results files of a league's races
 * (championship.ts). The organiser adds the files the game exports, picks the points, and gets the standings, teams,
 * a CSV and a Discord post. The season is kept in this browser and saved as one championship file to share; nothing
 * is uploaded.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { LEAD, SiteIntro, SitePage, TEXT_LINK } from "@/components/home/SitePage";
import { Card, NOTE, Section } from "@/components/stats/stats-ui";
import { Button, IconButton, Select, SettingRow, Stepper, TextField, Toggle, cx } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import {
  addRounds,
  byDate,
  cellText,
  championshipFile,
  championshipFileName,
  DEFAULT_SETTINGS,
  driverKey,
  parsePlaces,
  pointsText,
  POINTS_PRESETS,
  readChampionship,
  readResultsFile,
  roundLength,
  standings,
  standingsCsv,
  standingsDiscord,
  type ChampionshipEntry,
  type ChampionshipSettings,
  type PointsPresetId,
  type PointsSystem,
} from "@/lib/league/championship";
import type { ResultsFile } from "@/lib/net/results-export";
import { REPO_URL } from "@/lib/site";
import { webhookHint, type DiscordPost } from "@/lib/net/discord-webhook";
import { useDiscordPost } from "@/lib/net/use-discord-post";

/** The season as last left in this browser (a convenience: the championship file is the one to keep) */
const STORE_KEY = "lc.leagueChampionship";

type PresetChoice = PointsPresetId | "custom";

const PRESETS = Object.entries(POINTS_PRESETS) as [PointsPresetId, (typeof POINTS_PRESETS)[PointsPresetId]][];

/** The preset these points are: all of it, or else its places with the league's own bonuses */
function presetOf(points: PointsSystem): PresetChoice {
  const same = PRESETS.find(([, p]) => JSON.stringify(p.points) === JSON.stringify(points)) ?? PRESETS.find(([, p]) => p.points.places.join() === points.places.join());
  return same ? same[0] : "custom";
}

function download(text: string, type: string, fileName: string): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

const shortDate = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

export function LeagueStandings() {
  const [name, setName] = useState("");
  const [settings, setSettings] = useState<ChampionshipSettings>(DEFAULT_SETTINGS);
  const [entries, setEntries] = useState<ChampionshipEntry[]>([]);
  const [rounds, setRounds] = useState<ResultsFile[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [customText, setCustomText] = useState("");
  const [ownPoints, setOwnPoints] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const resultsInput = useRef<HTMLInputElement>(null);
  const seasonInput = useRef<HTMLInputElement>(null);

  // The season left in this browser last time
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const read = raw ? readChampionship(JSON.parse(raw)) : null;
      if (read && "championship" in read) {
        const c = read.championship;
        setName(c.name);
        setSettings(c.settings);
        setEntries(c.entries);
        setRounds(c.rounds);
        setCustomText(c.settings.points.places.join(", "));
        setOwnPoints(presetOf(c.settings.points) === "custom");
      }
    } catch {
      // Nothing kept, or storage is off: an empty season
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      if (rounds.length === 0 && !name && entries.length === 0) localStorage.removeItem(STORE_KEY);
      else localStorage.setItem(STORE_KEY, JSON.stringify(championshipFile(name, settings, entries, rounds)));
    } catch {
      // Full or off: the page works on without it
    }
  }, [loaded, name, settings, entries, rounds]);

  const table = useMemo(() => standings(rounds, settings, entries), [rounds, settings, entries]);
  const preset = ownPoints ? "custom" : presetOf(settings.points);

  const readFiles = async (files: FileList | null, season: boolean) => {
    if (!files || files.length === 0) return;
    const said: string[] = [];
    const added: ResultsFile[] = [];
    for (const f of Array.from(files).slice(0, 60)) {
      let raw: unknown;
      try {
        if (f.size > 8_000_000) throw new Error("too big");
        raw = JSON.parse(await f.text());
      } catch {
        said.push(`${f.name}: not a file this page reads`);
        continue;
      }
      if (season) {
        const read = readChampionship(raw);
        if ("error" in read) {
          said.push(`${f.name}: ${read.error.toLowerCase()}`);
          continue;
        }
        const c = read.championship;
        setName(c.name);
        setSettings(c.settings);
        setEntries(c.entries);
        setRounds(c.rounds);
        setCustomText(c.settings.points.places.join(", "));
        setOwnPoints(presetOf(c.settings.points) === "custom");
        if (read.skipped > 0) said.push(`${f.name}: ${read.skipped === 1 ? "1 round" : `${read.skipped} rounds`} in it could not be read`);
        break;
      }
      const read = readResultsFile(raw);
      if ("error" in read) said.push(`${f.name}: ${read.error.toLowerCase()}`);
      else added.push(read.file);
    }
    if (added.length > 0) {
      const next = addRounds(rounds, byDate(added));
      const folded = rounds.length + added.length - next.length;
      if (folded > 0) said.push(folded === 1 ? "A race added twice is one round: its latest or final file is kept" : `${folded} races added twice are one round each: their latest or final files are kept`);
      setRounds(next);
    }
    setNotes(said);
  };

  const setPoints = (patch: Partial<PointsSystem>) => setSettings((s) => ({ ...s, points: { ...s.points, ...patch } }));
  const choosePreset = (id: PresetChoice) => {
    setOwnPoints(id === "custom");
    // The league's own starts from the points there are; a preset brings its bonuses too
    if (id === "custom") setCustomText(settings.points.places.join(", "));
    else setSettings((s) => ({ ...s, points: POINTS_PRESETS[id].points }));
  };

  const moveRound = (i: number, by: -1 | 1) =>
    setRounds((prev) => {
      const j = i + by;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  // The entry list: a team for a driver, or another name of theirs merged into them
  const entryOf = (driverName: string) => entries.find((e) => driverKey(e.name) === driverKey(driverName));
  const setTeam = (driverName: string, team: string) =>
    setEntries((prev) => {
      const at = prev.findIndex((e) => driverKey(e.name) === driverKey(driverName));
      const cleaned = team.slice(0, 60);
      if (at < 0) return cleaned ? [...prev, { name: driverName, team: cleaned }] : prev;
      const next = [...prev];
      const { team: _old, ...rest } = next[at];
      next[at] = cleaned ? { ...rest, team: cleaned } : rest;
      return next;
    });
  const mergeInto = (driverName: string, target: string) =>
    setEntries((prev) => {
      const own = prev.find((e) => driverKey(e.name) === driverKey(driverName));
      const rest = prev.filter((e) => driverKey(e.name) !== driverKey(driverName));
      const at = rest.findIndex((e) => driverKey(e.name) === driverKey(target));
      const names = [driverName, ...(own?.aliases ?? [])];
      if (at < 0) return [...rest, { name: target, ...(own?.team ? { team: own.team } : {}), aliases: names }];
      const t = rest[at];
      rest[at] = { ...t, ...(t.team || !own?.team ? {} : { team: own.team }), aliases: [...(t.aliases ?? []), ...names].slice(0, 10) };
      return rest;
    });
  const split = (target: string, alias: string) =>
    setEntries((prev) =>
      prev.map((e) => (driverKey(e.name) === driverKey(target) ? { ...e, aliases: (e.aliases ?? []).filter((a) => driverKey(a) !== driverKey(alias)) } : e)),
    );

  const copyDiscord = () => {
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (!clip) return;
    void clip.writeText(standingsDiscord(table, name)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  const clearSeason = () => {
    setRounds([]);
    setEntries([]);
    setName("");
    setSettings(DEFAULT_SETTINGS);
    setOwnPoints(false);
    setNotes([]);
  };

  const hasRounds = rounds.length > 0;
  const presetOptions = [
    ...PRESETS.map(([id, p]) => ({ id: id as PresetChoice, label: p.label })),
    { id: "custom" as PresetChoice, label: "The league's own" },
  ];

  return (
    <SitePage wide>
      <SiteIntro title="League standings">
        <p className={LEAD}>
          A championship from your league&rsquo;s races. On each race&rsquo;s results screen press <strong>Export</strong>, then{" "}
          <strong>Download JSON</strong>, and add the files here. The standings are worked out in this browser; nothing goes to LibreCorsa&rsquo;s servers.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" icon={<Icon name="add" />} onClick={() => resultsInput.current?.click()}>
            Add results files
          </Button>
          <Button variant="secondary" icon={<Icon name="podium" />} onClick={() => seasonInput.current?.click()}>
            Open a championship file
          </Button>
          <input
            ref={resultsInput}
            type="file"
            accept=".json,application/json"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              void readFiles(e.target.files, false);
              e.target.value = "";
            }}
          />
          <input
            ref={seasonInput}
            type="file"
            accept=".json,application/json"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              void readFiles(e.target.files, true);
              e.target.value = "";
            }}
          />
        </div>
        {notes.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-live="polite">
            {notes.map((n, i) => (
              <li key={i} className="lc-body flex items-start gap-2 text-[14px] text-lc-slate">
                <Icon name="info" className="mt-0.5 shrink-0" />
                {n}
              </li>
            ))}
          </ul>
        ) : null}
      </SiteIntro>

      {!hasRounds ? (
        <Card>
          <p className={NOTE}>
            No races yet. A results file is made in the game: it has every car&rsquo;s place, laps and penalties. The room host&rsquo;s file is the
            official one. To share the season with your league, save it as a championship file: anyone can open it here and get the same standings.{" "}
            <a href={`${REPO_URL}/blob/main/docs/LEAGUES.md`} className={TEXT_LINK} target="_blank" rel="noopener noreferrer">
              Running a league
            </a>
          </p>
        </Card>
      ) : (
        <>
          <Section id="standings" title={name ? `${name}: drivers` : "Drivers"}>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Icon name="download" />}
                onClick={() => download(`${JSON.stringify(championshipFile(name, settings, entries, rounds), null, 2)}\n`, "application/json", championshipFileName(name, "json"))}
              >
                Save championship file
              </Button>
              <Button variant="secondary" size="sm" icon={<Icon name="download" />} onClick={() => download(`﻿${standingsCsv(table)}`, "text/csv;charset=utf-8", championshipFileName(name, "csv"))}>
                Download CSV
              </Button>
              <Button variant="secondary" size="sm" icon={<Icon name={copied ? "copied" : "copy"} />} onClick={copyDiscord}>
                {copied ? "Copied" : "Copy for Discord"}
              </Button>
            </div>
            <DiscordPostPanel
              make={(attach) => {
                const content = standingsDiscord(table, name);
                return {
                  content,
                  threadName: content.split("\n")[0].replace(/\*\*/g, ""),
                  ...(attach ? { file: { name: championshipFileName(name, "json"), text: `${JSON.stringify(championshipFile(name, settings, entries, rounds), null, 2)}\n`, type: "application/json" } } : {}),
                };
              }}
            />
            <StandingsTable table={table} />
            <p className="lc-hint m-0">
              A struck-out result is one of the driver&rsquo;s dropped rounds. <span className="lc-lbl">P</span> pole, <span className="lc-lbl">FL</span> fastest lap. Equal
              points are split on count-back: more wins, then more second places, and so on.
            </p>
          </Section>

          {table.teams.length > 0 ? (
            <Section id="teams" title="Teams">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[320px] text-start text-[14px]">
                  <thead>
                    <tr>
                      {["Pos", "Team", "Drivers", "Points"].map((h, i) => (
                        <th key={h} scope="col" className={cx("lc-lbl py-2 pe-4 whitespace-nowrap", i === 3 ? "text-end" : "text-start")}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.teams.map((t) => (
                      <tr key={t.team} className="border-t border-lc-titanium">
                        <td className="lc-data py-2 pe-4 text-lc-chalk">{t.position}</td>
                        <td className="py-2 pe-4 font-medium text-lc-chalk">{t.team}</td>
                        <td className="py-2 pe-4 text-lc-fog">{t.drivers.join(", ")}</td>
                        <td className="lc-data py-2 text-end text-lc-chalk">{pointsText(t.points)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="lc-hint m-0">A team scores every point its drivers do, dropped rounds too.</p>
            </Section>
          ) : null}

          <Section id="rounds" title="Rounds" intro="In the season's order. A race added twice is one round.">
            <ol className="m-0 flex list-none flex-col p-0">
              {table.rounds.map((r, i) => (
                <li key={`${r.raceId}-${i}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-lc-titanium py-2 first:border-t-0">
                  <span className="lc-data w-10 text-lc-slate">R{i + 1}</span>
                  <span className="min-w-[10rem] flex-1">
                    <span className="font-medium text-lc-chalk">{r.track}</span>
                    <span className="text-lc-slate">
                      {" "}
                      · {[roundLength(r), shortDate(r.date), `${r.cars} cars`, r.winner ? `won by ${r.winner}` : ""].filter(Boolean).join(" · ")}
                    </span>
                    {r.warnings.map((w) => (
                      <span key={w} className="ms-2 inline-flex items-center gap-1 text-[13px] text-lc-info">
                        <Icon name="warning" className="size-3.5" />
                        {w === "provisional" ? "Not final" : "Not the host's file"}
                      </span>
                    ))}
                  </span>
                  <span className="flex gap-1">
                    <IconButton size="sm" aria-label={`Move round ${i + 1} earlier`} icon={<Icon name="keyUp" />} disabled={i === 0} onClick={() => moveRound(i, -1)} />
                    <IconButton size="sm" aria-label={`Move round ${i + 1} later`} icon={<Icon name="keyDown" />} disabled={i === table.rounds.length - 1} onClick={() => moveRound(i, 1)} />
                    <IconButton size="sm" aria-label={`Remove round ${i + 1}`} icon={<Icon name="delete" />} onClick={() => setRounds((prev) => prev.filter((_, j) => j !== i))} />
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" icon={<Icon name="sort" />} onClick={() => setRounds((prev) => byDate(prev))}>
                Order by date
              </Button>
              <Button variant="secondary" size="sm" icon={<Icon name="delete" />} onClick={clearSeason}>
                Start a new season
              </Button>
            </div>
          </Section>
        </>
      )}

      <Section id="rules" title="Points">
        <Card>
          <div className="flex flex-col gap-1">
            <TextField label="Championship" value={name} onChange={(v) => setName(v.slice(0, 80))} placeholder="GT3 Cup 2027" />
            <SettingRow label="Points for each place">
              <Select options={presetOptions} value={preset} onChange={choosePreset} className="w-[22rem] max-w-full" />
            </SettingRow>
            {preset === "custom" ? (
              <TextField
                label="Points, first place first"
                value={customText}
                onChange={(v) => {
                  setCustomText(v);
                  setPoints({ places: parsePlaces(v) });
                }}
                hint={`${settings.points.places.length} places score: ${settings.points.places.map(pointsText).join(", ") || "none"}`}
              />
            ) : null}
            <SettingRow label="Points for pole" hint="The best grid place among the cars that score">
              <Stepper value={settings.points.pole} min={0} max={10} onChange={(v) => setPoints({ pole: v })} />
            </SettingRow>
            <SettingRow label="Points for the fastest lap">
              <Stepper value={settings.points.fastestLap} min={0} max={10} onChange={(v) => setPoints({ fastestLap: v })} />
            </SettingRow>
            <SettingRow label="Fastest lap only in the points" hint="A car outside the points with the fastest lap: nobody gets it">
              <Toggle checked={settings.points.fastestLapInPoints} onChange={(v) => setPoints({ fastestLapInPoints: v })} />
            </SettingRow>
            <SettingRow label="Retired cars score their place" hint="Classified as far as they got">
              <Toggle checked={settings.points.retiredScore} onChange={(v) => setPoints({ retiredScore: v })} />
            </SettingRow>
            <SettingRow label="Dropped rounds" hint="Each driver's worst rounds left out of their total; a missed round is the first to go">
              <Stepper value={settings.dropWorst} min={0} max={10} onChange={(v) => setSettings((s) => ({ ...s, dropWorst: v }))} />
            </SettingRow>
            <SettingRow label="AI drivers score" hint="Off: a room's AI cars are left out and the drivers keep their places among themselves">
              <Toggle checked={settings.aiScore} onChange={(v) => setSettings((s) => ({ ...s, aiScore: v }))} />
            </SettingRow>
          </div>
        </Card>
      </Section>

      {hasRounds ? (
        <Section id="entries" title="Entry list" intro="Teams, and drivers who raced under another name. A driver is found by name in every race.">
          <ul className="m-0 flex list-none flex-col p-0">
            {table.drivers.map((d) => {
              const entry = entryOf(d.name);
              const others = table.drivers.filter((o) => o.key !== d.key);
              return (
                <li key={d.key} className="flex flex-wrap items-end gap-x-4 gap-y-2 border-t border-lc-titanium py-3 first:border-t-0">
                  <span className="min-w-[9rem] flex-1 pb-3">
                    <span className="font-medium text-lc-chalk">{d.name}</span>
                    {(entry?.aliases ?? []).map((a) => (
                      <span key={a} className="ms-2 inline-flex items-center gap-1 text-[13px] text-lc-slate">
                        also {a}
                        <IconButton size="sm" aria-label={`${a} is not ${d.name}`} icon={<Icon name="close" />} onClick={() => split(d.name, a)} />
                      </span>
                    ))}
                  </span>
                  <TextField label="Team" value={entry?.team ?? ""} onChange={(v) => setTeam(d.name, v)} className="w-[14rem]" />
                  {others.length > 0 ? (
                    <Select
                      aria-label={`${d.name} is the same driver as`}
                      options={[{ id: "", label: "Same driver as…" }, ...others.map((o) => ({ id: o.name, label: o.name }))]}
                      value=""
                      onChange={(target) => target && mergeInto(d.name, target)}
                      className="mb-0.5 w-[14rem]"
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
    </SitePage>
  );
}

function StandingsTable({ table }: { table: ReturnType<typeof standings> }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-start text-[14px]">
        <thead>
          <tr>
            <th scope="col" className="lc-lbl py-2 pe-3 text-start">
              Pos
            </th>
            <th scope="col" className="lc-lbl py-2 pe-4 text-start">
              Driver
            </th>
            <th scope="col" className="lc-lbl py-2 pe-4 text-end">
              Points
            </th>
            {table.rounds.map((r, i) => (
              <th key={i} scope="col" className="lc-lbl py-2 pe-3 text-center whitespace-nowrap" title={`${r.track}, ${r.date}`}>
                R{i + 1}
              </th>
            ))}
            <th scope="col" className="lc-lbl py-2 text-end">
              Wins
            </th>
          </tr>
        </thead>
        <tbody>
          {table.drivers.map((d) => (
            <tr key={d.key} className="border-t border-lc-titanium">
              <td className="lc-data py-2 pe-3 text-lc-chalk">
                {d.position}
                {d.tied ? "=" : ""}
              </td>
              <td className="py-2 pe-4">
                <span className="block font-medium text-lc-chalk">
                  {d.number ? <span className="lc-data me-1.5 text-lc-slate">#{d.number}</span> : null}
                  {d.name}
                </span>
                {d.team ? <span className="block text-[12px] text-lc-slate">{d.team}</span> : null}
              </td>
              <td className="lc-data py-2 pe-4 text-end text-[16px] text-lc-chalk">{pointsText(d.points)}</td>
              {d.results.map((r, i) => (
                <td key={i} className={cx("py-2 pe-3 text-center whitespace-nowrap", r?.dropped && "line-through decoration-lc-slate")}>
                  {r ? (
                    <span className="inline-flex flex-col items-center leading-tight">
                      <span className={cx("lc-data", r.place === 1 && r.status !== "dq" && r.points > 0 ? "text-lc-volt" : r.dropped ? "text-lc-slate" : "text-lc-chalk")}>
                        {cellText(r)}
                        {r.pole ? <sup className="lc-lbl ms-0.5 text-[9px]">P</sup> : null}
                        {r.fastestLap ? <sup className="lc-lbl ms-0.5 text-[9px]">FL</sup> : null}
                      </span>
                      <span className="text-[11px] text-lc-slate">{pointsText(r.points)}</span>
                    </span>
                  ) : (
                    <span className="text-lc-slate" aria-label="Didn't race">
                      –
                    </span>
                  )}
                </td>
              ))}
              <td className="lc-data py-2 text-end text-lc-fog">{d.wins}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The standings posted to the league's Discord channel through its webhook, straight from this browser */
function DiscordPostPanel({ make }: { make: (attach: boolean) => DiscordPost }) {
  const discord = useDiscordPost();
  const [attach, setAttach] = useState(true);
  const failed = discord.state.kind === "failed" ? discord.state.result : null;
  const failure = !failed
    ? null
    : failed.reason === "bad_url"
      ? "That isn't a Discord webhook link."
      : failed.reason === "unknown_webhook"
        ? "Discord doesn't know this webhook. It was deleted, or the link is wrong."
        : failed.reason === "rate_limited"
          ? `Discord asks to wait ${failed.retryS} s before the next post.`
          : failed.reason === "network"
            ? "Couldn't reach Discord."
            : `Discord refused the post (error ${"status" in failed ? failed.status : 0}).`;
  return (
    <Card>
      <div className="flex flex-col gap-3">
        <h3 className="lc-lbl m-0">Post to your league&rsquo;s Discord</h3>
        {discord.editing ? (
          <TextField
            label="Discord webhook link"
            value={discord.draft}
            onChange={discord.setDraft}
            type="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://discord.com/api/webhooks/…"
            hint="In Discord: Server Settings, Integrations, Webhooks, then Copy Webhook URL. Kept in this browser only; the post goes straight from here to Discord."
            error={discord.draft.trim() && !discord.url ? "That isn't a Discord webhook link." : undefined}
          />
        ) : (
          <p className="lc-body m-0 flex flex-wrap items-center gap-x-2 text-lc-fog">
            <span>Posts through the webhook {webhookHint(discord.webhook ?? "")}</span>
            <Button size="sm" variant="ghost" onClick={discord.change}>
              Change
            </Button>
            <Button size="sm" variant="ghost" onClick={discord.forget}>
              Forget
            </Button>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            variant="secondary"
            size="sm"
            icon={<Icon name="share" />}
            disabled={!discord.url || discord.state.kind === "posting"}
            onClick={() => void discord.post(() => make(attach))}
          >
            {discord.state.kind === "posting" ? "Posting…" : "Post to Discord"}
          </Button>
          <label className="lc-body flex items-center gap-2 text-[14px]">
            <Toggle checked={attach} onChange={setAttach} aria-label="Attach the championship file" />
            Attach the championship file
          </label>
          {discord.editing && discord.webhook ? (
            <Button size="sm" variant="ghost" onClick={discord.cancelChange}>
              Cancel
            </Button>
          ) : null}
        </div>
        {discord.state.kind === "posted" ? (
          <p role="status" className="lc-body m-0 flex items-center gap-2 text-lc-gain">
            <Icon name="success" className="shrink-0" />
            Posted to Discord.
          </p>
        ) : null}
        {failure ? (
          <p role="alert" className="lc-body m-0 flex items-start gap-2 text-[14px] text-lc-loss">
            <Icon name="error" className="mt-0.5 shrink-0" />
            {failure}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
