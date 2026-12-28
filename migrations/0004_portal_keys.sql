-- Retain retired identities for explicit restores within this network only.
-- Private keys are never serialized into policy or revision records.
CREATE TABLE portal_keys (
  network_id TEXT NOT NULL REFERENCES networks(id) ON DELETE CASCADE,
  portal_id TEXT NOT NULL,
  secret TEXT NOT NULL,
  PRIMARY KEY(network_id,portal_id)
) STRICT;
