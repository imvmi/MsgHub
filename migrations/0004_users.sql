CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('owner','admin','user')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  auth_version INTEGER NOT NULL DEFAULT 0,
  push_token_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- The built-in owner's public username is ADMIN_USERNAME, resolved by the application.
INSERT INTO users(id,username,display_name,role,created_at,updated_at)
  VALUES('owner','@owner','超级管理员','owner',unixepoch(),unixepoch());

CREATE TABLE channels_scoped (
  owner_id TEXT NOT NULL DEFAULT 'owner' REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  config_encrypted TEXT NOT NULL,
  token_hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id,name)
);
INSERT INTO channels_scoped(name,type,enabled,config_encrypted,token_hash,created_at,updated_at)
  SELECT name,type,enabled,config_encrypted,token_hash,created_at,updated_at FROM channels;
DROP TABLE channels;
ALTER TABLE channels_scoped RENAME TO channels;
ALTER TABLE messages ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE webhooks ADD COLUMN owner_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE sessions ADD COLUMN user_id TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE sessions ADD COLUMN auth_version INTEGER NOT NULL DEFAULT 0;
CREATE INDEX messages_owner_created ON messages(owner_id,created_at DESC,id DESC);
CREATE INDEX webhooks_owner ON webhooks(owner_id);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE TABLE user_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  retention_days INTEGER NOT NULL DEFAULT 0 CHECK(retention_days BETWEEN 0 AND 3650)
);
INSERT INTO user_settings(user_id,retention_days)
  SELECT 'owner',CAST(value AS INTEGER) FROM settings WHERE key='retention_days';
