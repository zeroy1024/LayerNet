-- Preserve SQLite insertion order and ASCII NOCASE uniqueness without extensions.
CREATE TABLE networks (
    rowid bigint GENERATED ALWAYS AS IDENTITY,
    id text PRIMARY KEY,
    name text COLLATE "C" NOT NULL,
    cidr text NOT NULL,
    mtu bigint NOT NULL CHECK (mtu BETWEEN 576 AND 9000),
    revision bigint NOT NULL DEFAULT 1,
    network_secret text NOT NULL,
    policy text NOT NULL DEFAULT '',
    et_name text
);
CREATE UNIQUE INDEX networks_name ON networks (lower(name));

CREATE TABLE nodes (
    rowid bigint GENERATED ALWAYS AS IDENTITY,
    id text PRIMARY KEY,
    network_id text NOT NULL REFERENCES networks(id),
    name text COLLATE "C" NOT NULL,
    ip text NOT NULL,
    mtu_override bigint CHECK (mtu_override BETWEEN 576 AND 9000),
    token_digest bytea NOT NULL UNIQUE,
    machine_id text,
    revision bigint NOT NULL DEFAULT 1,
    applied_revision bigint,
    observed_ip text,
    observed_mtu bigint,
    version text,
    observed_name text,
    et_instance text,
    observing bigint NOT NULL DEFAULT 0 CHECK (observing IN (0,1)),
    revoked bigint NOT NULL DEFAULT 0 CHECK (revoked IN (0,1)),
    UNIQUE (network_id, ip)
);
CREATE UNIQUE INDEX nodes_name ON nodes (network_id, lower(name));

CREATE TABLE controller_mode (id bigint PRIMARY KEY CHECK (id=1), mode text NOT NULL);
CREATE TABLE revisions (
    network_id text NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    revision bigint NOT NULL,
    at bigint NOT NULL DEFAULT floor(extract(epoch FROM statement_timestamp())),
    summary text NOT NULL,
    snapshot text NOT NULL,
    PRIMARY KEY (network_id, revision)
);
CREATE TABLE activity (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    network_id text NOT NULL,
    node_id text,
    kind text NOT NULL,
    message text NOT NULL,
    at bigint NOT NULL DEFAULT floor(extract(epoch FROM statement_timestamp()))
);
CREATE INDEX activity_net ON activity(network_id,id DESC);
CREATE INDEX activity_at ON activity(at);

CREATE TABLE samples (
    node_id text NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    minute bigint NOT NULL,
    rx bigint NOT NULL,
    tx bigint NOT NULL,
    counter_epoch text,
    PRIMARY KEY (node_id, minute)
) WITH (fillfactor=85);
CREATE INDEX samples_minute ON samples(minute);

CREATE TABLE portal_keys (
    network_id text NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    portal_id text NOT NULL,
    secret text NOT NULL,
    PRIMARY KEY (network_id, portal_id)
);
CREATE TABLE identity_keys (
    network_id text NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
    subject text NOT NULL,
    secret text NOT NULL,
    PRIMARY KEY (network_id, subject)
);
