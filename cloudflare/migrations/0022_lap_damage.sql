-- Whether car damage was on for a board lap (cloudflare/api/board.ts `damageColumn`, LapConditions.damage): 1 when the
-- game judged damage for the whole lap, 0 when it was off at some point of it, NULL when the lap does not say (every lap
-- stored before this, and laps sent by older games). NULL reads as unknown, never as damage on: the board shows no
-- damage icon for it and the damage filter (`damage=1`) leaves it out. Not part of a lap's class (laps_driver_class):
-- a driver still keeps one lap per class, the fastest, whatever its damage.
ALTER TABLE laps ADD COLUMN damage INTEGER;
