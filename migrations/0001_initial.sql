-- Initial schema. Applied automatically by the Worker on its first request.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('owner','admin','user')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  auth_version INTEGER NOT NULL DEFAULT 0,
  push_token_hash TEXT,
  push_auth_required INTEGER NOT NULL DEFAULT 0 CHECK(push_auth_required IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- The built-in super administrator; its public username comes from ADMIN_USERNAME.
INSERT INTO users(id,username,display_name,role,created_at,updated_at)
  VALUES('owner','@owner','超级管理员','owner',unixepoch(),unixepoch());

CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  retention_days INTEGER NOT NULL DEFAULT 0 CHECK(retention_days BETWEEN 0 AND 3650)
);
INSERT INTO user_settings(user_id,retention_days) VALUES('owner',0);

CREATE TABLE channels (
  owner_id TEXT NOT NULL DEFAULT 'owner' REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  config_json TEXT NOT NULL,
  token_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,name)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'owner',
  channel TEXT NOT NULL,
  payload TEXT NOT NULL,
  async INTEGER NOT NULL CHECK(async IN (0,1)),
  status INTEGER NOT NULL DEFAULT 1,
  request_key TEXT,
  request_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX messages_created ON messages(created_at DESC,id DESC);
CREATE INDEX messages_owner_created ON messages(owner_id,created_at DESC,id DESC);
CREATE UNIQUE INDEX message_request_key ON messages(request_key) WHERE request_key IS NOT NULL;

CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  channel_name TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_enqueued_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  error TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX deliveries_message ON deliveries(message_id);
CREATE INDEX deliveries_outbox ON deliveries(status,next_attempt_at,last_enqueued_at);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'owner',
  auth_version INTEGER NOT NULL DEFAULT 0,
  admin_fingerprint TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_challenges (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_version INTEGER NOT NULL,
  admin_fingerprint TEXT NOT NULL,
  totp_fingerprint TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX login_challenges_expiry ON login_challenges(expires_at);

CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX rate_expiry ON rate_limits(expires_at);

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL DEFAULT 'owner',
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  auth_required INTEGER NOT NULL DEFAULT 0 CHECK(auth_required IN (0,1)),
  token_hash TEXT NOT NULL,
  extract_rule TEXT NOT NULL,
  condition_rule TEXT NOT NULL DEFAULT '[]',
  construct_rule TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX webhooks_owner ON webhooks(owner_id);

CREATE TABLE shares (
  token_hash TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX share_message ON shares(message_id);

CREATE TABLE provider_tokens (
  cache_key TEXT PRIMARY KEY,
  token_value TEXT,
  expires_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT
);
CREATE INDEX provider_tokens_expiry ON provider_tokens(expires_at,lease_until);
