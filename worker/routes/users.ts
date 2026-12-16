import { Hono } from 'hono';
import { ApiError } from '../errors';
import { field, parseInput } from '../input';
import { activeUser, adminUsername, asActor, ownerId, type UserRow } from '../identity';
import { hashPassword, verifyPassword } from '../passwords';
import { hashToken } from '../security';
import type { AppEnv } from '../types';
import type { Envelope, Profile, UserSummary } from '../../shared/api';

export const userRoutes = new Hono<{ Bindings: AppEnv }>();
const now = () => Math.floor(Date.now() / 1000);
function admin(env: AppEnv) {
  if (!env.ACTOR || env.ACTOR.role === 'user') throw new ApiError('需要管理员权限', 403);
  return env.ACTOR;
}
function displayName(body: Record<string, unknown>, fallback: string) {
  const name = body.display_name === undefined ? fallback : field(body, 'display_name', 256);
  if (!name.trim() || Array.from(name).length > 64) throw new ApiError('显示名称需为 1–64 个字符');
  return name;
}
async function manageable(env: AppEnv, id: string) {
  const actor = admin(env);
  const row = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first<UserRow>();
  if (!row) throw new ApiError('用户不存在', 404);
  if (id === 'owner' || id === actor.id || (actor.role === 'admin' && row.role !== 'user'))
    throw new ApiError('不能管理自己、超级管理员或同级管理员', 403);
  return row;
}
function publicUser(env: AppEnv, row: UserRow): UserSummary {
  return {
    ...asActor(env, row),
    enabled: !!row.enabled,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
userRoutes.get('/self', async (c) => {
  const row = await activeUser(c.env, ownerId(c.env));
  return c.json({
    success: true,
    data: {
      ...publicUser(c.env, row),
      has_password: !!row.password_hash,
      has_push_token: !!row.push_token_hash,
      push_auth_required: !!row.push_auth_required,
      push_path: `/push/${encodeURIComponent(asActor(c.env, row).username)}`,
    },
  } satisfies Envelope<Profile>);
});
userRoutes.put('/self', async (c) => {
  const row = await activeUser(c.env, ownerId(c.env)),
    body = await parseInput(c.req.raw);
  const name = displayName(body, row.display_name);
  let password = row.password_hash;
  if (body.password !== undefined) {
    if (
      row.password_hash &&
      !(await verifyPassword(field(body, 'current_password', 1024), row.password_hash))
    )
      throw new ApiError('当前密码不正确');
    password = await hashPassword(field(body, 'password', 1024));
  }
  const result = await c.env.DB.prepare(
    'UPDATE users SET display_name=?,password_hash=?,auth_version=auth_version+?,updated_at=? WHERE id=? AND auth_version=? AND enabled=1',
  )
    .bind(name, password, body.password === undefined ? 0 : 1, now(), row.id, row.auth_version)
    .run();
  if (!result.meta.changes) throw new ApiError('用户状态已变化，请重新登录', 409);
  return c.json({ success: true, reauthenticate: body.password !== undefined });
});
userRoutes.post('/self/token', async (c) => {
  const id = ownerId(c.env);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await c.env.DB.prepare(
    'UPDATE users SET push_token_hash=?,push_auth_required=1,updated_at=? WHERE id=? AND enabled=1',
  )
    .bind(await hashToken(token), now(), id)
    .run();
  return c.json({ success: true, data: { token } });
});
userRoutes.put('/self/push-auth', async (c) => {
  const row = await activeUser(c.env, ownerId(c.env)),
    body = await parseInput(c.req.raw);
  if (typeof body.enabled !== 'boolean') throw new ApiError('enabled 必须为布尔值');
  const supplied = body.token === undefined ? '' : field(body, 'token', 512).trim();
  const token = body.enabled
    ? supplied || (!row.push_token_hash ? crypto.randomUUID() + crypto.randomUUID() : undefined)
    : undefined;
  const hash = body.enabled ? (token ? await hashToken(token) : row.push_token_hash) : null;
  const result = await c.env.DB.prepare(
    'UPDATE users SET push_auth_required=?,push_token_hash=?,updated_at=? WHERE id=? AND enabled=1 AND push_auth_required=? AND push_token_hash IS ?',
  )
    .bind(body.enabled ? 1 : 0, hash, now(), row.id, row.push_auth_required, row.push_token_hash)
    .run();
  if (!result.meta.changes) throw new ApiError('推送设置已变化，请刷新后重试', 409);
  return c.json({
    success: true,
    data: { push_auth_required: body.enabled, has_push_token: !!hash, ...(token ? { token } : {}) },
  });
});
userRoutes.get('/', async (c) => {
  admin(c.env);
  const page = Number(c.req.query('p') || 0),
    query = c.req.query('q') || '';
  if (!Number.isSafeInteger(page) || page < 0 || page > 10000 || query.length > 200)
    throw new ApiError('分页或搜索参数无效');
  const pattern = `%${query.replace(/[\\%_]/g, '\\$&')}%`;
  const where =
    " WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' OR (id='owner' AND ? LIKE ? ESCAPE '\\')";
  const params = [pattern, pattern, adminUsername(c.env), pattern];
  const rows = await c.env.DB.prepare(
    `SELECT id,username,display_name,role,enabled,auth_version,created_at,updated_at FROM users${where} ORDER BY created_at,id LIMIT 20 OFFSET ?`,
  )
    .bind(...params, page * 20)
    .all<UserRow>();
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users${where}`)
    .bind(...params)
    .first<{ n: number }>();
  return c.json({
    success: true,
    data: rows.results.map((r) => publicUser(c.env, r)),
    total: total?.n || 0,
    page,
  } satisfies Envelope<UserSummary[]>);
});
userRoutes.post('/', async (c) => {
  const actor = admin(c.env),
    body = await parseInput(c.req.raw);
  const username = field(body, 'username', 32);
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(username))
    throw new ApiError('用户名需为 1–32 位字母、数字、下划线或短横线');
  if (username === adminUsername(c.env)) throw new ApiError('用户名已存在', 409);
  const name = displayName(body, username),
    role = body.role ?? 'user';
  if (!['user', 'admin'].includes(String(role))) throw new ApiError('角色无效');
  if (role === 'admin' && actor.role !== 'owner')
    throw new ApiError('只有超级管理员可以创建管理员', 403);
  if (await c.env.DB.prepare('SELECT id FROM users WHERE username=?').bind(username).first())
    throw new ApiError('用户名已存在', 409);
  const password = await hashPassword(field(body, 'password', 1024)),
    id = crypto.randomUUID(),
    time = now();
  const result = await c.env.DB.prepare(
    `INSERT INTO users(id,username,display_name,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(username) DO NOTHING`,
  )
    .bind(id, username, name, password, role, time, time)
    .run();
  if (!result.meta.changes) throw new ApiError('用户名已存在', 409);
  return c.json({
    success: true,
    data: { id, username, display_name: name, role, enabled: true, created_at: time },
  });
});
userRoutes.patch('/:id', async (c) => {
  const row = await manageable(c.env, c.req.param('id')),
    body = await parseInput(c.req.raw);
  const name = displayName(body, row.display_name),
    role = body.role ?? row.role;
  if (!['admin', 'user'].includes(String(role))) throw new ApiError('角色无效');
  if (role !== row.role && c.env.ACTOR!.role !== 'owner')
    throw new ApiError('只有超级管理员可以调整角色', 403);
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean')
    throw new ApiError('enabled 必须为布尔值');
  const password =
    body.password === undefined
      ? row.password_hash
      : await hashPassword(field(body, 'password', 1024));
  const enabled = body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0;
  const revoke = role !== row.role || enabled !== row.enabled || body.password !== undefined;
  const result = await c.env.DB.prepare(
    'UPDATE users SET display_name=?,role=?,enabled=?,password_hash=?,auth_version=auth_version+?,updated_at=? WHERE id=? AND auth_version=?',
  )
    .bind(name, role, enabled, password, revoke ? 1 : 0, now(), row.id, row.auth_version)
    .run();
  if (!result.meta.changes) throw new ApiError('用户状态已变化，请刷新后重试', 409);
  return c.json({ success: true });
});
userRoutes.delete('/:id', async (c) => {
  const row = await manageable(c.env, c.req.param('id'));
  if (row.enabled) throw new ApiError('请先禁用用户再删除', 409);
  if (
    await c.env.DB.prepare(
      "SELECT d.id FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE m.owner_id=? AND d.status IN ('pending','processing') LIMIT 1",
    )
      .bind(row.id)
      .first()
  )
    throw new ApiError('用户仍有未结束的投递，请等待处理完成后删除', 409);
  const guard = 'EXISTS(SELECT 1 FROM users WHERE id=? AND enabled=0 AND auth_version=?)';
  await c.env.DB.batch([
    ...['sessions', 'webhooks', 'messages', 'channels'].map((table) =>
      c.env.DB.prepare(
        `DELETE FROM ${table} WHERE ${table === 'sessions' ? 'user_id' : 'owner_id'}=? AND ${guard}`,
      ).bind(row.id, row.id, row.auth_version),
    ),
    c.env.DB.prepare('DELETE FROM users WHERE id=? AND enabled=0 AND auth_version=?').bind(
      row.id,
      row.auth_version,
    ),
  ]);
  return c.json({ success: true });
});
