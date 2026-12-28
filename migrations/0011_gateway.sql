CREATE TABLE gateway_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    address TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    relay_data INTEGER NOT NULL CHECK (relay_data IN (0, 1) AND relay_data <= enabled)
) STRICT;
INSERT INTO gateway_settings VALUES (1, 0, '', 0, 0);
