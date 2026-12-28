-- A legacy ET UUID may be shared by clients on different hosts.
-- Keep LayerNet's policy references and per-session ownership independent.
ALTER TABLE networks ADD COLUMN et_name TEXT;
ALTER TABLE nodes ADD COLUMN et_instance TEXT;
ALTER TABLE nodes ADD COLUMN observing INTEGER NOT NULL DEFAULT 0 CHECK(observing IN (0,1));
