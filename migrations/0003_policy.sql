ALTER TABLE networks ADD COLUMN policy TEXT NOT NULL DEFAULT '';
CREATE TABLE controller_mode (id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL) STRICT;
-- All earlier databases are loopback-only.
INSERT INTO controller_mode SELECT 1, 'lab' WHERE EXISTS(SELECT 1 FROM networks);
CREATE TABLE revisions (
    network_id TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch()),
    summary TEXT NOT NULL, snapshot TEXT NOT NULL,
    PRIMARY KEY(network_id,revision)
) STRICT;
CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    network_id TEXT NOT NULL, node_id TEXT, kind TEXT NOT NULL,
    message TEXT NOT NULL, at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX activity_net ON activity(network_id,id DESC);
CREATE TABLE samples (
    node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    minute INTEGER NOT NULL, rx INTEGER NOT NULL, tx INTEGER NOT NULL,
    PRIMARY KEY(node_id,minute)
) STRICT;
