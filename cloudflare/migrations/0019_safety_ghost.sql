-- The safety ghost of the open races (src/lib/net/safety-rating.ts, cloudflare/api/race.ts, behind SAFETY_GHOSTS): a
-- driver whose rating falls under the ghost line races as a ghost until it is back over a line that rises each time.
-- `ghosted`: 1 while on it; `ghost_count`: the times they have been put on it. Both move only while the ghost is on.
ALTER TABLE safety_ratings ADD COLUMN ghosted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE safety_ratings ADD COLUMN ghost_count INTEGER NOT NULL DEFAULT 0;
