-- Dedicated channel push token kept in plain text so the console can show it when editing.
-- token_hash is still what push requests are checked against; rows saved before this keep only the hash.
ALTER TABLE channels ADD COLUMN token TEXT;
