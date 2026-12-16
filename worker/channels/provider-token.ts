import { DeliveryError } from '../errors';
import { hashToken } from '../security';
import type { AppEnv } from '../types';
export interface ProviderToken {
  value: string;
  stored: string;
  key: string;
}
const now = () => Math.floor(Date.now() / 1000);
export async function cachedToken(
  env: AppEnv,
  identity: string[],
  refresh: () => Promise<{ token: unknown; expires: unknown }>,
): Promise<ProviderToken> {
  const key = await hashToken(JSON.stringify(identity)),
    deadline = Date.now() + 5000;
  do {
    const row = await env.DB.prepare(
      'SELECT token_value,expires_at FROM provider_tokens WHERE cache_key=?',
    )
      .bind(key)
      .first<{ token_value: string | null; expires_at: number }>();
    if (row?.token_value && row.expires_at > now())
      return { value: row.token_value, stored: row.token_value, key };
    const lease = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      `INSERT INTO provider_tokens(cache_key,lease_until,lease_token) VALUES(?,?,?)
      ON CONFLICT(cache_key) DO UPDATE SET lease_until=excluded.lease_until,lease_token=excluded.lease_token
      WHERE provider_tokens.lease_until<=? AND provider_tokens.expires_at<=? RETURNING cache_key`,
    )
      .bind(key, now() + 30, lease, now(), now())
      .first();
    if (claimed) {
      try {
        const { token, expires } = await refresh();
        if (
          typeof token !== 'string' ||
          !token ||
          token.length > 4096 ||
          typeof expires !== 'number' ||
          !Number.isFinite(expires) ||
          expires <= 0
        )
          throw new DeliveryError('上游未返回有效的访问令牌或有效期');
        const stored = token,
          ttl = Math.floor(Math.min(expires, 7200));
        const updated = await env.DB.prepare(
          'UPDATE provider_tokens SET token_value=?,expires_at=?,lease_until=0,lease_token=NULL WHERE cache_key=? AND lease_token=?',
        )
          .bind(stored, now() + Math.max(1, ttl - Math.min(120, Math.floor(ttl / 10))), key, lease)
          .run();
        if (!updated.meta.changes) throw new DeliveryError('访问令牌刷新租约已过期，请重试', true);
        return { value: token, stored, key };
      } finally {
        await env.DB.prepare(
          'UPDATE provider_tokens SET lease_until=0,lease_token=NULL WHERE cache_key=? AND lease_token=?',
        )
          .bind(key, lease)
          .run();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new DeliveryError('访问令牌正在刷新，请稍后重试', true, 5);
}
export async function invalidateToken(env: AppEnv, token: ProviderToken) {
  await env.DB.prepare(
    'UPDATE provider_tokens SET expires_at=0 WHERE cache_key=? AND token_value=?',
  )
    .bind(token.key, token.stored)
    .run();
}

/**
 * Calls a provider with a cached access token. `call` returns an error when the provider rejected
 * the token itself; the token is then dropped and the call retried once with a fresh one.
 */
export async function withProviderToken(
  env: AppEnv,
  identity: string[],
  refresh: () => Promise<{ token: unknown; expires: unknown }>,
  call: (token: string) => Promise<DeliveryError | void>,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await cachedToken(env, identity, refresh);
    const rejected = await call(token.value);
    if (!rejected) return;
    // An old request must not invalidate a newer token refreshed by another consumer.
    await invalidateToken(env, token);
    if (attempt) throw rejected;
  }
}
