import { Hono } from 'hono';
import { getChannel } from '../channels/config';
import { rateLimit } from '../auth';
import { nowSeconds } from '../delivery';
import { ApiError } from '../errors';
import { ownerId, ownWebhook } from '../identity';
import { field, parseInput, pushInput, record } from '../input';
import { hashToken } from '../security';
import { constructMessage, validateRules } from '../webhook';
import { type AppEnv } from '../types';
import type { Envelope, Webhook } from '../../shared/api';

export const webhookRoutes = new Hono<{ Bindings: AppEnv }>();
for (const path of ['/webhook/:id', '/webhook/:id/*'])
  webhookRoutes.use(path, async (c, next) => {
    await ownWebhook(c.env, c.req.param('id')!);
    await next();
  });

webhookRoutes.post('/webhook-preview', async (c) => {
  await rateLimit(c.env, `webhook-preview:${ownerId(c.env)}`, 60, 60);
  const body = await parseInput(c.req.raw, 98304),
    input = record(body.input);
  if (new TextEncoder().encode(JSON.stringify(input)).byteLength > 32768)
    throw new ApiError('示例请求超过 32768 字节限制', 413);
  // The same validation and rendering path as inbound requests, without submit().
  const rules = validateRules(body.extract_rule, body.construct_rule, body.condition_rule);
  return c.json({ success: true, data: pushInput(constructMessage(rules, input)).payload });
});
webhookRoutes.get('/webhook', async (c) => {
  const rows = await c.env.DB.prepare(
    'SELECT id,name,channel,enabled,auth_required,extract_rule,condition_rule,construct_rule,created_at,updated_at FROM webhooks WHERE owner_id=? ORDER BY created_at DESC',
  )
    .bind(ownerId(c.env))
    .all<Webhook>();
  return c.json({ success: true, data: rows.results } satisfies Envelope<Webhook[]>);
});
webhookRoutes.post('/webhook', async (c) => {
  const body = await parseInput(c.req.raw),
    name = field(body, 'name', 64),
    channel = field(body, 'channel', 256);
  if (!name.trim()) throw new ApiError('请填写 Webhook 名称');
  if (!(await getChannel(c.env, channel)).enabled) throw new ApiError('目标渠道已禁用');
  const rules = validateRules(body.extract_rule, body.construct_rule, body.condition_rule);
  if (body.auth_required !== undefined && typeof body.auth_required !== 'boolean')
    throw new ApiError('auth_required 必须为布尔值');
  const auth = body.auth_required === true,
    id = crypto.randomUUID(),
    token = auth ? crypto.randomUUID() + crypto.randomUUID() : undefined,
    now = nowSeconds();
  const inserted = await c.env.DB.prepare(
    'INSERT INTO webhooks(id,name,channel,token_hash,extract_rule,condition_rule,construct_rule,created_at,updated_at,owner_id,auth_required) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND enabled=1)',
  )
    .bind(
      id,
      name,
      channel,
      token ? await hashToken(token) : '',
      JSON.stringify(rules.extract),
      JSON.stringify(rules.condition),
      JSON.stringify(rules.construct),
      now,
      now,
      ownerId(c.env),
      auth ? 1 : 0,
      ownerId(c.env),
    )
    .run();
  if (!inserted.meta.changes) throw new ApiError('用户已禁用', 403);
  return c.json({
    success: true,
    data: { id, ...(token ? { token } : {}), auth_required: auth, path: `/webhook/${id}` },
  });
});
webhookRoutes.put('/webhook/:id', async (c) => {
  const body = await parseInput(c.req.raw),
    name = field(body, 'name', 64),
    channel = field(body, 'channel', 256);
  if (!name.trim()) throw new ApiError('请填写 Webhook 名称');
  await getChannel(c.env, channel);
  if (body.auth_required !== undefined && typeof body.auth_required !== 'boolean')
    throw new ApiError('auth_required 必须为布尔值');
  const id = c.req.param('id');
  const old = await c.env.DB.prepare(
    'SELECT auth_required,token_hash,condition_rule FROM webhooks WHERE id=?',
  )
    .bind(id)
    .first<{ auth_required: number; token_hash: string; condition_rule: string }>();
  if (!old) throw new ApiError('Webhook 不存在', 404);
  const rules = validateRules(
    body.extract_rule,
    body.construct_rule,
    body.condition_rule === undefined ? JSON.parse(old.condition_rule) : body.condition_rule,
  );
  const auth = body.auth_required === undefined ? !!old.auth_required : body.auth_required;
  const token = auth && !old.auth_required ? crypto.randomUUID() + crypto.randomUUID() : undefined;
  const hash = auth ? (token ? await hashToken(token) : old.token_hash) : '';
  const result = await c.env.DB.prepare(
    'UPDATE webhooks SET name=?,channel=?,extract_rule=?,condition_rule=?,construct_rule=?,auth_required=?,token_hash=?,updated_at=? WHERE id=? AND auth_required=? AND token_hash=?',
  )
    .bind(
      name,
      channel,
      JSON.stringify(rules.extract),
      JSON.stringify(rules.condition),
      JSON.stringify(rules.construct),
      auth ? 1 : 0,
      hash,
      nowSeconds(),
      id,
      old.auth_required,
      old.token_hash,
    )
    .run();
  if (!result.meta.changes) throw new ApiError('Webhook 状态已变化，请刷新后重试', 409);
  return c.json({
    success: true,
    data: { id, path: `/webhook/${id}`, auth_required: auth, ...(token ? { token } : {}) },
  });
});
webhookRoutes.patch('/webhook/:id', async (c) => {
  const body = await parseInput(c.req.raw);
  if (typeof body.enabled !== 'boolean') throw new ApiError('enabled 必须为布尔值');
  const result = await c.env.DB.prepare('UPDATE webhooks SET enabled=?,updated_at=? WHERE id=?')
    .bind(body.enabled ? 1 : 0, nowSeconds(), c.req.param('id'))
    .run();
  if (!result.meta.changes) throw new ApiError('Webhook 不存在', 404);
  return c.json({ success: true });
});
webhookRoutes.post('/webhook/:id/rotate', async (c) => {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const result = await c.env.DB.prepare(
    'UPDATE webhooks SET token_hash=?,updated_at=? WHERE id=? AND auth_required=1',
  )
    .bind(await hashToken(token), nowSeconds(), c.req.param('id'))
    .run();
  if (!result.meta.changes) throw new ApiError('请先启用 Authorization 鉴权', 409);
  return c.json({ success: true, data: { token } });
});
webhookRoutes.delete('/webhook/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM webhooks WHERE id=?').bind(c.req.param('id')).run();
  return c.json({ success: true });
});
