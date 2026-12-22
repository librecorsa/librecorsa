-- The V4 build's physics revision each board lap was driven on (LapConditions.simRev), so a later change to one car or
-- circuit can tell its laps apart. NULL on every lap from before Physics V4.
ALTER TABLE laps ADD COLUMN sim_rev INTEGER;
