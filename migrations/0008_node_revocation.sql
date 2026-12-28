-- Independent of policy history. Restoring a network revision must never
-- restore a node's management or coordination authorization.
ALTER TABLE nodes ADD COLUMN revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1));
