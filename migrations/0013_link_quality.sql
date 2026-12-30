-- An alert changes state in place. Older, immutable events have no key.
ALTER TABLE activity ADD COLUMN link_episode TEXT;
ALTER TABLE activity ADD COLUMN link_target TEXT;
CREATE UNIQUE INDEX link_episode_id ON activity(link_episode);
CREATE INDEX active_link_events ON activity(at) WHERE link_episode IS NOT NULL AND kind='loss';
CREATE INDEX activity_recent ON activity(network_id, at DESC, id DESC);

CREATE TABLE link_samples (
    source_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    span INTEGER NOT NULL CHECK(span IN (60,300)),
    at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(source_id,target_id,span,at)
) STRICT;
CREATE INDEX link_samples_at ON link_samples(span,at);
CREATE INDEX link_samples_target ON link_samples(target_id);
