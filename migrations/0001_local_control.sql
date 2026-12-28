-- A network owns both the node and its EasyTier instance. The node UUID is
-- the instance UUID, never the runtime process ID reported by a heartbeat.
CREATE TABLE networks (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT COLLATE NOCASE UNIQUE NOT NULL,
    cidr TEXT NOT NULL,
    mtu INTEGER NOT NULL CHECK (mtu BETWEEN 576 AND 9000),
    revision INTEGER NOT NULL DEFAULT 1,
    network_secret TEXT NOT NULL
) STRICT;

CREATE TABLE nodes (
    id TEXT PRIMARY KEY NOT NULL,
    network_id TEXT NOT NULL REFERENCES networks(id),
    name TEXT COLLATE NOCASE NOT NULL,
    ip TEXT NOT NULL,
    mtu_override INTEGER CHECK (mtu_override BETWEEN 576 AND 9000),
    token_digest BLOB NOT NULL UNIQUE,
    machine_id TEXT,
    revision INTEGER NOT NULL DEFAULT 1,
    applied_revision INTEGER,
    observed_ip TEXT,
    observed_mtu INTEGER,
    version TEXT,
    UNIQUE (network_id, name),
    UNIQUE (network_id, ip)
) STRICT;
