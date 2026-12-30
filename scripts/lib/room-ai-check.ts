/** What the room AI checks share (verify-room-ai-race.ts, verify-room-ai-trouble.ts): a room to race in, on the Test Pad by default */
import { seededRng } from '../../src/lib/sim/ai-tuning';
import { isRoomAiId } from '../../src/lib/net/wire';
import { loadCircuit, RoomAiRace, type RoomAiRaceOptions, type Side } from './room-race-harness';

export const isBot = (id: string): boolean => isRoomAiId(id);
/** The AI cars as `s` drew them last frame */
export const botsOf = (s: Side) => s.peers.filter((p) => p.bot);
export const racing = (h: RoomAiRace): boolean => h.host.frame?.phase === 'racing';
/** The AI cars on the host */
export const cars = (h: RoomAiRace) => h.field?.roomCars() ?? [];

/** Runs `body` on a room of `opts`, every run the same: the lights' hold, the ids and the damage are drawn from `seed` */
export async function room(opts: Omit<RoomAiRaceOptions, 'trackId' | 'vehicle'> & { trackId?: string }, body: (h: RoomAiRace) => Promise<void>, seed = 1): Promise<void> {
  const trackId = opts.trackId ?? 'test_pad';
  const { track, root } = loadCircuit(trackId)!;
  const realRandom = Math.random;
  Math.random = seededRng(seed);
  const h = await RoomAiRace.create(track, root, { vehicle: 'lc26', ...opts, trackId });
  try {
    await body(h);
  } finally {
    Math.random = realRandom;
    await h.close();
  }
}

/** Steps until `done` (at most `maxS` of the page's time): whether it came */
export async function until(h: RoomAiRace, maxS: number, done: () => boolean): Promise<boolean> {
  for (let i = 0; i < maxS * 60; i++) {
    await h.step();
    if (done()) return true;
  }
  return false;
}
