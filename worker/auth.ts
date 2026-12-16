import { activeUser, asActor, type Actor } from './identity';
import { ApiError } from './errors';
import { bearer, equalToken, hashToken } from './security';
import { totpCode, verifyTotp } from './totp';
import type { AppEnv } from './types';

export const SESSION_COOKIE = 'mp_session';
const now = () => Math.floor(Date.now() / 1000);
export function configured(env: AppEnv): void {
  if (!env.ADMIN_PASSWORD) {
    throw new ApiError('请先配置非空管理密码', 503);
  }
}
export function cookieToken(request: Request): string {
  return (
    request.headers
      .get('Cookie')
      ?.split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith(`${SESSION_COOKIE}=`))
      ?.slice(SESSION_COOKIE.length + 1) || ''
  );
}
export function sameOrigin(request: Request): void {
  if (request.headers.get('Origin') !== new URL(request.url).origin)
    throw new ApiError('请求来源无效，请从本服务的管理页面操作', 403);
}
export function sessionCookie(token: string, request: Request, maxAge = 28800): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${new URL(request.url).protocol === 'https:' ? '; Secure' : ''}`;
}
export async function authenticate(env: AppEnv, request: Request): Promise<Actor> {
  configured(env);
  const token = bearer(request);
  if (token) {
    if (await equalToken(token, env.ADMIN_PASSWORD))
      return asActor(env, await activeUser(env, 'owner'));
    throw new ApiError('无效的管理 Token', 401);
  }
  const session = cookieToken(request);
  if (!session) throw new ApiError('请先登录', 401);
  const row = await env.DB.prepare(
    'SELECT admin_fingerprint,user_id,auth_version FROM sessions WHERE token_hash=? AND expires_at>?',
  )
    .bind(await hashToken(session), now())
    .first<{ admin_fingerprint: string; user_id: string; auth_version: number }>();
  if (!row) throw new ApiError('登录已失效，请重新登录', 401);
  const user = await env.DB.prepare('SELECT * FROM users WHERE id=? AND enabled=1')
    .bind(row.user_id)
    .first<import('./identity').UserRow>();
  if (
    !user ||
    user.auth_version !== row.auth_version ||
    (row.user_id === 'owner' &&
      !(await equalToken(row.admin_fingerprint, await hashToken(env.ADMIN_PASSWORD))))
  )
    throw new ApiError('登录已失效，请重新登录', 401);
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) sameOrigin(request);
  return asActor(env, user);
}
export async function rateLimit(
  env: AppEnv,
  key: string,
  limit: number,
  seconds: number,
): Promise<void> {
  const timestamp = now();
  const bucket = Math.floor(timestamp / seconds);
  const hashed = await hashToken(`${key}:${bucket}`);
  const result = await env.DB.prepare(
    `INSERT INTO rate_limits(key,count,expires_at) VALUES(?,1,?)
    ON CONFLICT(key) DO UPDATE SET count=count+1 RETURNING count`,
  )
    .bind(hashed, (bucket + 1) * seconds)
    .first<{ count: number }>();
  if (!result || result.count > limit) throw new ApiError('请求过于频繁，请稍后重试', 429);
}
export async function createSession(env: AppEnv, actor?: Actor): Promise<string> {
  const user = actor ?? asActor(env, await activeUser(env, 'owner'));
  const token = crypto.randomUUID() + crypto.randomUUID();
  const inserted = await env.DB.prepare(
    'INSERT INTO sessions(token_hash,admin_fingerprint,expires_at,user_id,auth_version) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND enabled=1 AND auth_version=?)',
  )
    .bind(
      await hashToken(token),
      user.id === 'owner' ? await hashToken(env.ADMIN_PASSWORD) : '',
      now() + 28800,
      user.id,
      user.auth_version,
      user.id,
      user.auth_version,
    )
    .run();
  if (!inserted.meta.changes) throw new ApiError('登录状态已变化，请重试', 401);
  return token;
}

export async function createLoginChallenge(env: AppEnv, actor: Actor): Promise<string> {
  if (actor.role !== 'owner') throw new ApiError('仅超级管理员需要两步验证', 403);
  if (!env.ADMIN_TOTP_SECRET) throw new ApiError('请先配置 ADMIN_TOTP_SECRET', 503);
  // Validate the Base32 secret before acknowledging the password step.
  await totpCode(env.ADMIN_TOTP_SECRET, 0);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO login_challenges(token_hash,user_id,auth_version,admin_fingerprint,totp_fingerprint,expires_at)
    VALUES(?,?,?,?,?,?)`,
  )
    .bind(
      await hashToken(token),
      actor.id,
      actor.auth_version,
      actor.id === 'owner' ? await hashToken(env.ADMIN_PASSWORD) : '',
      await hashToken(env.ADMIN_TOTP_SECRET),
      now() + 300,
    )
    .run();
  return token;
}

export async function completeLoginChallenge(
  env: AppEnv,
  challenge: string,
  code: string,
): Promise<{ actor: Actor; session: string }> {
  const tokenHash = await hashToken(challenge);
  const row = await env.DB.prepare(
    `SELECT user_id,auth_version,admin_fingerprint,totp_fingerprint FROM login_challenges
    WHERE token_hash=? AND expires_at>?`,
  )
    .bind(tokenHash, now())
    .first<{
      user_id: string;
      auth_version: number;
      admin_fingerprint: string;
      totp_fingerprint: string;
    }>();
  if (!row) throw new ApiError('验证请求已失效，请重新登录', 401);
  const user = await env.DB.prepare('SELECT * FROM users WHERE id=? AND enabled=1')
    .bind(row.user_id)
    .first<import('./identity').UserRow>();
  if (
    !user ||
    user.role !== 'owner' ||
    user.auth_version !== row.auth_version ||
    !(await equalToken(row.totp_fingerprint, await hashToken(env.ADMIN_TOTP_SECRET || ''))) ||
    (user.id === 'owner' &&
      !(await equalToken(row.admin_fingerprint, await hashToken(env.ADMIN_PASSWORD))))
  ) {
    throw new ApiError('验证请求已失效，请重新登录', 401);
  }
  if (!(await verifyTotp(env.ADMIN_TOTP_SECRET, code))) throw new ApiError('验证码不正确', 401);
  const deleted = await env.DB.prepare(
    'DELETE FROM login_challenges WHERE token_hash=? AND expires_at>?',
  )
    .bind(tokenHash, now())
    .run();
  if (!deleted.meta.changes) throw new ApiError('验证请求已失效，请重新登录', 401);
  const actor = asActor(env, user);
  return { actor, session: await createSession(env, actor) };
}
