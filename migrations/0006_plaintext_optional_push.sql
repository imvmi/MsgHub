-- Guard for legacy encrypted data (pre-plaintext versions); always passes on a fresh database.
-- Fail before renaming if any legacy encrypted data has not been converted.
CREATE TABLE plaintext_migration_guard (ready INTEGER NOT NULL CHECK(ready=1));
INSERT INTO plaintext_migration_guard VALUES(CASE WHEN
  EXISTS(SELECT 1 FROM channels WHERE NOT json_valid(config_encrypted)) OR
  EXISTS(SELECT 1 FROM users WHERE password_hash LIKE 'pbkdf2-sha256-hmac-v1$%' AND
    length(password_hash)-length(replace(password_hash,'$',''))<>4)
  THEN 0 ELSE 1 END);
DROP TABLE plaintext_migration_guard;
ALTER TABLE channels RENAME COLUMN config_encrypted TO config_json;
-- Cached provider tokens can be fetched again with the existing channel credentials.
DELETE FROM provider_tokens;
ALTER TABLE provider_tokens RENAME COLUMN token_encrypted TO token_value;
ALTER TABLE users ADD COLUMN push_auth_required INTEGER NOT NULL DEFAULT 0 CHECK(push_auth_required IN (0,1));
UPDATE users SET push_token_hash=NULL;
