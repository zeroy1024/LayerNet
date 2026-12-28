CREATE TABLE control_samples (
    at INTEGER PRIMARY KEY,
    cpu REAL,
    rss INTEGER,
    p95 INTEGER
) STRICT;

CREATE TABLE control_incidents (
    rule TEXT NOT NULL,
    severity TEXT NOT NULL,
    message TEXT NOT NULL,
    started INTEGER NOT NULL,
    ended INTEGER,
    PRIMARY KEY (rule,started)
) STRICT;

CREATE INDEX control_incidents_ended ON control_incidents(ended);
