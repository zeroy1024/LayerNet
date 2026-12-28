CREATE TABLE backup_policy (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    interval_hours INTEGER NOT NULL CHECK (interval_hours IN (6, 12, 24, 168)),
    keep_count INTEGER NOT NULL CHECK (keep_count IN (7, 14, 30, 60)),
    started_at INTEGER NOT NULL
) STRICT;

INSERT INTO backup_policy VALUES (1, 0, 1, 24, 30, unixepoch());
