CREATE TABLE gateway_settings (
    id BIGINT PRIMARY KEY CHECK (id = 1),
    revision BIGINT NOT NULL CHECK (revision >= 0),
    address TEXT NOT NULL,
    enabled BIGINT NOT NULL CHECK (enabled IN (0, 1)),
    relay_data BIGINT NOT NULL CHECK (relay_data IN (0, 1) AND relay_data <= enabled)
);
INSERT INTO gateway_settings VALUES (1, 0, '', 0, 0);
