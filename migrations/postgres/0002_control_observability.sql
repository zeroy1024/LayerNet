CREATE TABLE control_samples (
    at bigint PRIMARY KEY,
    cpu double precision,
    rss bigint,
    p95 bigint
);

CREATE TABLE control_incidents (
    rule text NOT NULL,
    severity text NOT NULL,
    message text NOT NULL,
    started bigint NOT NULL,
    ended bigint,
    PRIMARY KEY (rule, started)
);

CREATE INDEX control_incidents_ended ON control_incidents(ended);
