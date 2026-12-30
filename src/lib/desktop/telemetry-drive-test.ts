/**
 * What the desktop app's telemetry export is told about the drive (desktop/telemetry-drive.ts), headless:
 *
 *   npx tsx src/lib/desktop/telemetry-drive-test.ts
 *
 *  1. Only a drive logs: the menus, the loading screen and a replay say no drive runs
 *  2. The session's word for each kind of drive
 *  3. The player's name only when they chose it; a made-up or empty name never
 *  4. The time zone as minutes east of UTC, left out when it isn't one
 */
import { telemetryDriveFor, telemetrySession, type TelemetryDriveInput } from "./telemetry-drive";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) return;
  failures++;
  console.error(`FAIL ${name}${detail ? `: ${detail}` : ""}`);
}

const base: TelemetryDriveInput = {
  phase: "driving",
  replay: false,
  raceKind: "practice",
  qualifying: false,
  career: false,
  solo: "hotLap",
  circuit: "RISE Motordrome",
  car: "LC-GT3",
  driverName: "Ayşe",
  driverNameGenerated: false,
  timezoneOffsetMin: -180,
};

// 1
for (const phase of ["loading", "title", "wizard"] as const) {
  const d = telemetryDriveFor({ ...base, phase });
  check(`no drive while ${phase}`, d.driving === false && d.car === undefined, JSON.stringify(d));
}
check("no drive in a replay", telemetryDriveFor({ ...base, replay: true }).driving === false);
const d = telemetryDriveFor(base);
check("a drive", d.driving && d.car === "LC-GT3" && d.circuit === "RISE Motordrome", JSON.stringify(d));

// 2
check("hot lap", telemetrySession(base) === "Hot lap");
check("a room's practice", telemetrySession({ ...base, solo: "practice" }) === "Practice");
check("free roam and a hill climb", telemetrySession({ ...base, solo: "freeRoam" }) === "Free roam" && telemetrySession({ ...base, solo: "hillClimb" }) === "Hill climb");
check("qualifying", telemetrySession({ ...base, qualifying: true }) === "Qualifying");
check("race", telemetrySession({ ...base, raceKind: "ai" }) === "Race");
check("online", telemetrySession({ ...base, raceKind: "mp", qualifying: true }) === "Online");
check("career", telemetrySession({ ...base, career: true, raceKind: "ai" }) === "Career");

// 3
check("a chosen name", d.driver === "Ayşe", String(d.driver));
check("a made-up name stays out", telemetryDriveFor({ ...base, driverNameGenerated: true }).driver === null);
check("an empty name stays out", telemetryDriveFor({ ...base, driverName: "  " }).driver === null);

// 4
check("east of UTC", d.utcOffsetMin === 180, String(d.utcOffsetMin));
check("west of UTC", telemetryDriveFor({ ...base, timezoneOffsetMin: 300 }).utcOffsetMin === -300);
check("not a time zone", !("utcOffsetMin" in telemetryDriveFor({ ...base, timezoneOffsetMin: Number.NaN })));
check("too far", !("utcOffsetMin" in telemetryDriveFor({ ...base, timezoneOffsetMin: 900 })));

if (failures > 0) {
  console.error(`telemetry-drive: ${failures} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`telemetry-drive: ${checks} checks passed`);
