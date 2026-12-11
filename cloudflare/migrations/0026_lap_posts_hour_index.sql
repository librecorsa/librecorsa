-- Index lap_posts by hour so the Worker's scheduled cron (`pruneLapPosts`) deletes expired hourly counters
-- via an index range scan instead of scanning the entire table.
CREATE INDEX IF NOT EXISTS lap_posts_hour ON lap_posts (hour);
