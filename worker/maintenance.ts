import { nowSeconds } from './delivery';
import type { AppEnv } from './types';

export async function maintenance(env: AppEnv) {
  const now = nowSeconds();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM provider_tokens WHERE expires_at<=? AND lease_until<=?').bind(
      now,
      now,
    ),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM login_challenges WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM shares WHERE expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE expires_at<=?').bind(now),
  ]);
  await env.DB.prepare(
    `DELETE FROM messages WHERE id IN (
    SELECT m.id FROM messages m JOIN user_settings s ON s.user_id=m.owner_id
    WHERE s.retention_days>0 AND m.created_at<?-s.retention_days*86400 AND m.status IN(2,3)
    AND NOT EXISTS(SELECT 1 FROM deliveries WHERE message_id=m.id AND status IN('pending','processing'))
    ORDER BY m.created_at LIMIT 100)`,
  )
    .bind(now)
    .run();
}
