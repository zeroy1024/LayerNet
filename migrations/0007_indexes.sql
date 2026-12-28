-- Speed up periodic housekeeping pruning on single-connection SQLite pool.
CREATE INDEX IF NOT EXISTS samples_minute ON samples(minute);
CREATE INDEX IF NOT EXISTS activity_at ON activity(at);
