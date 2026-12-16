CREATE TABLE provider_tokens (
  cache_key TEXT PRIMARY KEY,
  token_encrypted TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT
);
CREATE INDEX provider_tokens_expiry ON provider_tokens(expires_at, lease_until);
