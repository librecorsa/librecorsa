-- Every driver's safety rating starts again (src/lib/net/safety-rating.ts) as race control starts enforcing: the
-- ratings so far were scored no-fault while it only logged (both cars of a contact lost points), so a driver who was
-- hit could stand under the safety ghost's line. With no row a driver is at the start (50, no races). The per-race
-- history in safety_races stays, and still keeps a race from being counted twice.
DELETE FROM safety_ratings;
