-- Test-stage upgrade: existing URLs remain usable without an Authorization header.
ALTER TABLE webhooks ADD COLUMN auth_required INTEGER NOT NULL DEFAULT 0 CHECK(auth_required IN (0,1));
UPDATE webhooks SET token_hash='';
