import { Hono } from 'hono';
import { getChannel } from '../channels/config';
import { enqueueDeliveries, nowSeconds } from '../delivery';
import { ApiError } from '../errors';
import { defaultChannel, ownerId, ownMessage } from '../identity';
import { parseInput, pushInput } from '../input';
import { hashToken } from '../security';
import { idempotencyKey, submit } from '../submit';
import { type AppEnv, type MessageRow } from '../types';
import type { Envelope, MessageDetail, MessageSummary } from '../../shared/api';

export const messageRoutes = new Hono<{ Bindings: AppEnv }>();
for (const path of ['/message/:id', '/message/:id/*'])
  messageRoutes.use(path, async (c, next) => {
    await ownMessage(c.env, c.req.param('id')!);
    await next();
  });

messageRoutes.get('/overview', async (c) => {
  const [counts, channels, hooks] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(
      'SELECT status,COUNT(*) AS n FROM messages WHERE owner_id=? GROUP BY status',
    ).bind(ownerId(c.env)),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM channels WHERE enabled=1 AND owner_id=?').bind(
      ownerId(c.env),
    ),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM webhooks WHERE enabled=1 AND owner_id=?').bind(
      ownerId(c.env),
    ),
  ]);
  return c.json({
    success: true,
    data: {
      statuses: counts?.results,
      channels: channels?.results[0]?.n ?? 0,
      webhooks: hooks?.results[0]?.n ?? 0,
    },
  });
});
messageRoutes.post('/send', async (c) => {
  const input = pushInput(await parseInput(c.req.raw));
  const channel = await getChannel(c.env, input.channel || (await defaultChannel(c.env)));
  return c.json(
    await submit(
      c.env,
      channel,
      input.payload,
      input.async,
      idempotencyKey(c.req.raw, `console:${channel.name}`),
    ),
  );
});
messageRoutes.get('/message', async (c) => {
  const page = Number(c.req.query('p') || '0');
  if (!Number.isSafeInteger(page) || page < 0 || page > 10000)
    throw new ApiError('p 必须为 0–10000 的整数');
  const q = c.req.query('q') ?? '';
  if (q.length > 200) throw new ApiError('搜索词过长');
  const status = c.req.query('status') || '';
  if (status && !['1', '2', '3', '4'].includes(status)) throw new ApiError('状态过滤无效');
  const clauses: string[] = ['owner_id=?'],
    params: (string | number)[] = [ownerId(c.env)];
  if (q) {
    clauses.push(
      "(json_extract(payload,'$.title') LIKE ? ESCAPE '\\' OR json_extract(payload,'$.description') LIKE ? ESCAPE '\\' OR json_extract(payload,'$.content') LIKE ? ESCAPE '\\')",
    );
    const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    params.push(pattern, pattern, pattern);
  }
  if (status) {
    clauses.push('status=?');
    params.push(Number(status));
  }
  if (c.req.query('channel')) {
    clauses.push('channel=?');
    params.push(c.req.query('channel')!);
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
  const [rows, total] = await c.env.DB.batch<MessageSummary & { n: number }>([
    c.env.DB.prepare(
      `SELECT id,channel,status,async,created_at,json_extract(payload,'$.title') AS title FROM messages${where} ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET ?`,
    ).bind(...params, page * 20),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM messages${where}`).bind(...params),
  ]);
  return c.json({
    success: true,
    data: rows?.results ?? [],
    total: total?.results[0]?.n ?? 0,
    page,
  } satisfies Envelope<MessageSummary[]>);
});
messageRoutes.delete('/message', async (c) => {
  const body = await parseInput(c.req.raw);
  if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 100)
    throw new ApiError('请选择 1–100 条消息');
  const ids = [...new Set(body.ids)];
  if (
    ids.length !== body.ids.length ||
    ids.some((id) => typeof id !== 'string' || !id || id.length > 128)
  )
    throw new ApiError('消息 ID 列表无效');
  const placeholders = ids.map(() => '?').join(',');
  const owner = ownerId(c.env);
  const selected = await c.env.DB.prepare(
    `SELECT id FROM messages WHERE owner_id=? AND id IN (${placeholders})`,
  )
    .bind(owner, ...ids)
    .all();
  if (selected.results.length !== ids.length) throw new ApiError('部分消息不存在', 404);
  const pending = await c.env.DB.prepare(
    `SELECT d.id FROM deliveries d JOIN messages m ON m.id=d.message_id
    WHERE m.owner_id=? AND m.id IN (${placeholders}) AND d.status IN('pending','processing') LIMIT 1`,
  )
    .bind(owner, ...ids)
    .first();
  if (pending) throw new ApiError('所选消息中仍有正在处理的投递', 409);
  const result = await c.env.DB.prepare(
    `DELETE FROM messages WHERE owner_id=? AND id IN (${placeholders})
    AND (SELECT COUNT(*) FROM messages WHERE owner_id=? AND id IN (${placeholders}))=?
    AND NOT EXISTS(SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id
      WHERE m.owner_id=? AND m.id IN (${placeholders}) AND d.status IN('pending','processing')) RETURNING id`,
  )
    .bind(owner, ...ids, owner, ...ids, ids.length, owner, ...ids)
    .all<{ id: string }>();
  if (result.results.length !== ids.length) throw new ApiError('消息状态已变化，请刷新后重试', 409);
  return c.json({ success: true, data: { deleted: result.results.length } });
});
messageRoutes.post('/message/:id/retry', async (c) => {
  const id = c.req.param('id');
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id=?')
    .bind(id)
    .first<MessageRow>();
  if (!row) throw new ApiError('消息不存在', 404);
  const results = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare(
      `UPDATE deliveries SET status='pending',attempts=0,next_attempt_at=0,last_enqueued_at=0,lease_until=0,
      lease_token=NULL,error=NULL,updated_at=? WHERE message_id=? AND status='failed' AND
      (SELECT status FROM messages WHERE id=?)=3 RETURNING id`,
    ).bind(nowSeconds(), id, id),
    c.env.DB.prepare(
      "UPDATE messages SET async=1,status=4 WHERE id=? AND EXISTS(SELECT 1 FROM deliveries WHERE message_id=? AND status='pending')",
    ).bind(id, id),
  ]);
  const ids = results[0]?.results.map((r) => String(r.id)) ?? [];
  if (!ids.length) throw new ApiError('没有可重试的失败项，或消息仍在处理中', 409);
  const queued = await enqueueDeliveries(c.env, ids);
  return c.json({ success: true, uuid: id, queued, retried: ids.length });
});
messageRoutes.delete('/message/:id', async (c) => {
  const result = await c.env.DB.prepare(
    `DELETE FROM messages WHERE id=? AND NOT EXISTS
    (SELECT 1 FROM deliveries WHERE message_id=messages.id AND status IN('pending','processing'))`,
  )
    .bind(c.req.param('id'))
    .run();
  if (!result.meta.changes) throw new ApiError('消息不存在或仍在处理中', 409);
  return c.json({ success: true });
});
messageRoutes.post('/message/:id/share', async (c) => {
  const id = c.req.param('id');
  if (!(await c.env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(id).first()))
    throw new ApiError('消息不存在', 404);
  const body = await parseInput(c.req.raw),
    hours = Number(body.hours ?? 24);
  if (![1, 24, 168].includes(hours)) throw new ApiError('分享有效期只能为 1、24 或 168 小时');
  const token = crypto.randomUUID() + crypto.randomUUID(),
    expires = nowSeconds() + hours * 3600;
  await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare('DELETE FROM shares WHERE message_id=?').bind(id),
    c.env.DB.prepare('INSERT INTO shares(token_hash,message_id,expires_at) VALUES(?,?,?)').bind(
      await hashToken(token),
      id,
      expires,
    ),
  ]);
  return c.json({ success: true, data: { path: `/share/${token}`, expires_at: expires } });
});
messageRoutes.delete('/message/:id/share', async (c) => {
  await c.env.DB.prepare('DELETE FROM shares WHERE message_id=?').bind(c.req.param('id')).run();
  return c.json({ success: true });
});
messageRoutes.get('/message/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id = ? AND owner_id=?')
    .bind(c.req.param('id'), ownerId(c.env))
    .first<MessageRow>();
  if (!row) throw new ApiError('消息不存在', 404);
  const deliveries = await c.env.DB.prepare(
    'SELECT id,channel_name,target,status,attempts,error,updated_at FROM deliveries WHERE message_id = ?',
  )
    .bind(row.id)
    .all<MessageDetail['deliveries'][number]>();
  return c.json({
    success: true,
    data: { ...row, payload: JSON.parse(row.payload), deliveries: deliveries.results },
  } satisfies Envelope<MessageDetail>);
});
