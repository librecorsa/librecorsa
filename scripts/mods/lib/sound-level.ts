/**
 * How loud a car's sound bank plays against the game's own cars. The game plays a bank's loops at the levels baked into
 * their files (src/lib/sim/lc26-audio.ts reads no level of its own), so a bank made louder or quieter than the others
 * is heard so beside them: a mod car that drowns the field, or one the player can hardly hear over the tyres.
 *
 * The level is the engine's at full throttle near the top of its range (85 % of its limiter), the on-load loops' power
 * summed as the player mixes them: neighbouring anchors crossfaded at equal power, or, in a bank ported from FMOD's own
 * mix, every loop at its gain over the revs and the throttle. The game's 18 banks, measured so on 10 Dec 2026 at each
 * car's own limiter, sit at -13.5 dB rms, from -16.5 (the AMG GT3 outside) to -10.5 (the Zonda's cockpit); the hosted
 * Red Bull Ford engine of the 2026 Prototype, levelled by its author, is not among them.
 */
import { lerpTable, type Lc26AudioManifest } from "../../../src/lib/sim/lc26-audio";

/** The game's banks' engine at full throttle near the top of the range (dB rms): typical, and the quietest and loudest */
export const GAME_ENGINE_DB = { typical: -13.5, quietest: -16.5, loudest: -10.5 } as const;

/** How far past the game's range a bank may sit before the check says so (dB) */
const SLACK_DB = 3;

type View = "int" | "ext";
type Entry = Lc26AudioManifest["engine"]["int"][number] & { gain?: [number, number][]; throttle?: [number, number][] };

/**
 * The engine's level at full throttle near the top of its range in one view (dB rms), at 85 % of `limiterRpm` (the
 * bank's own limiter, mod.json's `sound.limiterRpm`), else of its highest on-load anchor; null without on-load loops. In
 * a bank from FMOD's mix a loop's `rpm` is its pitch's root, not where it plays (the 300ZX JGTC's go up to 12 500 on a
 * 9 000 rpm engine), so the limiter is the measure there
 */
export function engineLevelDb(m: Lc26AudioManifest, view: View, limiterRpm?: number): number | null {
  const on = ((m.engine?.[view] ?? []) as Entry[]).filter((e) => e.layer === "on" && Number.isFinite(e.rms) && e.rms > 0);
  if (!on.length) return null;
  const rpm = 0.85 * (limiterRpm && limiterRpm > 0 ? limiterRpm : Math.max(...on.map((e) => e.rpm)));
  const db = (x: number) => 20 * Math.log10(Math.max(1e-9, x));
  if (on.some((e) => e.gain)) {
    const layer = m.throttleGain?.[view]?.on;
    const tg = layer?.length ? lerpTable(layer, 1) : 1;
    const power = on.reduce((p, e) => p + ((e.gain ? lerpTable(e.gain, rpm) : 1) * (e.throttle ? lerpTable(e.throttle, 1) : 1) * tg * e.rms) ** 2, 0);
    return db(Math.sqrt(power));
  }
  const s = [...on].sort((a, b) => a.rpm - b.rpm);
  for (let i = 0; i + 1 < s.length; i++) {
    const [a, b] = [s[i], s[i + 1]];
    if (rpm >= a.rpm && rpm <= b.rpm && b.rpm > a.rpm) {
      const t = (rpm - a.rpm) / (b.rpm - a.rpm);
      return db(Math.hypot(Math.cos((t * Math.PI) / 2) * a.rms, Math.sin((t * Math.PI) / 2) * b.rms));
    }
  }
  return db(s[s.length - 1].rms);
}

/** The bank's level against the game's, in words; `ok` false when it sits well outside their range */
export function soundLevelWords(m: Lc26AudioManifest, limiterRpm?: number): { ok: boolean; words: string } {
  const views = (["int", "ext"] as const).map((v) => ({ v, db: engineLevelDb(m, v, limiterRpm) }));
  const missing = views.filter((x) => x.db === null).map((x) => (x.v === "int" ? "the cockpit" : "outside"));
  if (missing.length) return { ok: false, words: `its bank has no on-throttle engine loops for ${missing.join(" or ")}, so the game plays its own engine sound there` };
  const said = views.map(({ v, db }) => `${db!.toFixed(1)} dB ${v === "int" ? "in the cockpit" : "outside"}`).join(" and ");
  const loudest = Math.max(...views.map((x) => x.db!));
  const quietest = Math.min(...views.map((x) => x.db!));
  if (loudest > GAME_ENGINE_DB.loudest + SLACK_DB) {
    return { ok: false, words: `its engine plays at ${said} at full throttle: ${(loudest - GAME_ENGINE_DB.typical).toFixed(0)} dB louder than the game's cars (about ${GAME_ENGINE_DB.typical} dB), so it will drown them out. Lower its loops' level` };
  }
  if (quietest < GAME_ENGINE_DB.quietest - SLACK_DB) {
    return { ok: false, words: `its engine plays at ${said} at full throttle: ${(GAME_ENGINE_DB.typical - quietest).toFixed(0)} dB quieter than the game's cars (about ${GAME_ENGINE_DB.typical} dB), so it will be hard to hear beside them. Raise its loops' level` };
  }
  return { ok: true, words: `its engine plays at ${said} at full throttle, as loud as the game's cars (about ${GAME_ENGINE_DB.typical} dB)` };
}
