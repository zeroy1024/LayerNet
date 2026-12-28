-- Adjacent readings only belong to the same counter when their epoch matches.
ALTER TABLE samples ADD COLUMN counter_epoch TEXT;
