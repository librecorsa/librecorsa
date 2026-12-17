/**
 * A page on the V4 test physics online (npx tsx src/lib/net/v4-online-guard-test.ts): it races no open (scheduled)
 * race, whose result the race server stores with the open races' results and ratings as one on the game's own physics,
 * and a page without `?sim=` still can.
 */
import { MultiplayerSyncManager } from "../sim/multiplayer-sync";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const g = globalThis as unknown as Record<string, unknown>;
let sockets: string[] = [];
class FakeSocket {
  readyState = 0;
  binaryType = "arraybuffer";
  onopen: unknown = null;
  onmessage: unknown = null;
  onclose: unknown = null;
  onerror: unknown = null;
  constructor(url: string) {
    sockets.push(url);
  }
  send(): void {}
  close(): void {}
}
g.WebSocket = FakeSocket;
const page = (search: string) => {
  g.window = { location: { search, origin: "http://localhost:3000", href: `http://localhost:3000/play${search}`, protocol: "http:", host: "localhost:3000", hostname: "localhost" } };
};

// 1. Scheduled races
for (const search of ["?sim=v4", "?sim=v4&v4field=1", "?sim=sidecar", "?sim=wasm-mt", "?sim=wasm-st"]) {
  page(search);
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  mp.joinScheduledRace();
  check(`1. ${search}: no open race joined, said so`, sockets.length === 0 && mp.raceStatus.state === "error" && mp.raceStatus.text.length > 0 && !mp.inScheduledRace, `${sockets.join()} ${mp.raceStatus.state}`);
}
{
  page("?car=lc26");
  sockets = [];
  const mp = new MultiplayerSyncManager({ clock: () => 0 });
  mp.joinScheduledRace();
  check("1. a page without ?sim= joins the open race as ever", sockets.length > 0 || mp.raceStatus.state === "joining", `${sockets.join()} ${mp.raceStatus.state}`);
  mp.leaveScheduledRace();
}

console.log(failures === 0 ? `All ${checks} V4 online guard checks passed.` : `${failures} of ${checks} checks failed.`);
process.exit(failures > 0 ? 1 : 0);
