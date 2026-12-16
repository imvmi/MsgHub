import {hashToken} from '../src/security';
import {env} from 'cloudflare:workers';
import {applyD1Migrations} from 'cloudflare:test';
import {afterEach, beforeAll, beforeEach, vi} from 'vitest';
import {assertNetworkDone, resetNetwork} from './network';

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  resetNetwork();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM provider_tokens'),
    env.DB.prepare('DELETE FROM shares'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM login_challenges'),
    env.DB.prepare('DELETE FROM rate_limits'),
    env.DB.prepare('DELETE FROM webhooks'),
    env.DB.prepare("UPDATE settings SET value='0' WHERE key='retention_days'"),
    env.DB.prepare('DELETE FROM deliveries'),
    env.DB.prepare('DELETE FROM messages'),
    env.DB.prepare('DELETE FROM channels'),
    env.DB.prepare("DELETE FROM user_settings WHERE user_id<>'owner'"),
    env.DB.prepare("UPDATE user_settings SET retention_days=0 WHERE user_id='owner'"),
    env.DB.prepare("DELETE FROM users WHERE id<>'owner'"),
    env.DB.prepare("UPDATE users SET password_hash=NULL,auth_version=0,enabled=1,push_auth_required=1,push_token_hash=?,display_name='超级管理员' WHERE id='owner'").bind(await hashToken('test-push-token-00000000000000000000000000000')),
  ]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  assertNetworkDone();
});
