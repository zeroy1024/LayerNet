-- Identify the previous saved ET instance until its replacement is verified.
ALTER TABLE nodes ADD COLUMN retired_grant_public text;
