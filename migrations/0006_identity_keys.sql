-- Sealed ET identity keys. Keep distinct keys for full members and grants.
CREATE TABLE identity_keys (
  network_id TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  secret TEXT NOT NULL,
  PRIMARY KEY(network_id,subject)
) STRICT;
