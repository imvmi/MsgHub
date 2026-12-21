import { Hono } from 'hono';
import { validateConfig } from '../channels';
import { channelName, getChannel, publicChannel, resolveTargets } from '../channels/config';
import { nowSeconds } from '../delivery';
import { ApiError } from '../errors';
import { defaultChannel, ownerId } from '../identity';
import { field, parseInput, record } from '../input';
import { hashToken } from '../security';
import { type AppEnv, type ChannelRow } from '../types';
import { isSecretHeader, type ChannelSummary, type Envelope } from '../../shared/api';

export const channelRoutes = new Hono<{ Bindings: AppEnv }>();

channelRoutes.get('/channel', async (c) => {
  if (c.req.query('name') !== undefined)
    return c.json({
      success: true,
      data: publicChannel(await getChannel(c.env, c.req.query('name')!)),
    });
  const rows = await c.env.DB.prepare(
    'SELECT name,type,enabled,token_hash,created_at,updated_at FROM channels WHERE owner_id=? ORDER BY name',
  )
    .bind(ownerId(c.env))
    .all<Omit<ChannelRow, 'config_json'>>();
  return c.json({
    success: true,
    data: rows.results.map(({ token_hash, ...row }) => ({ ...row, has_token: !!token_hash })),
  } satisfies Envelope<ChannelSummary[]>);
});

channelRoutes.put('/channel', async (c) => {
  const name = channelName(c.req.query('name') ?? '');
  if (name === 'none') throw new ApiError('none 是保留的内置渠道');
  const body = await parseInput(c.req.raw);
  const type = field(body, 'type', 32);
  let supplied = body.config;
  if (body.preserve_secrets === true) {
    const old = await getChannel(c.env, name);
    if (old.type !== type) throw new ApiError('更换渠道类型时需重新填写完整配置');
    const incoming = record(supplied);
    supplied = {
      ...incoming,
      url: incoming.url || old.config.url,
      secret: incoming.secret || old.config.secret,
    };
    // An empty credential-like header value keeps the stored value.
    if (Array.isArray(incoming.headers) && old.config.headers) {
      const stored = new Map(old.config.headers.map((h) => [h.name.toLowerCase(), h.value]));
      supplied = {
        ...record(supplied),
        headers: incoming.headers.map((item: unknown) => {
          const header = record(item);
          const name = typeof header.name === 'string' ? header.name.trim() : '';
          return header.value === '' && isSecretHeader(name)
            ? { name, value: stored.get(name.toLowerCase()) ?? '' }
            : header;
        }),
      };
    }
  }
  const config = validateConfig(type, supplied);
  if (type === 'group') {
    if (config.members?.some((m) => m.channel === name)) throw new ApiError('群组不能包含自身');
    await resolveTargets(
      c.env,
      { name, type: 'group', enabled: true, config, tokenHash: null },
      '',
    );
  }
  const previous = await c.env.DB.prepare(
    'SELECT token_hash,token FROM channels WHERE owner_id=? AND name = ?',
  )
    .bind(ownerId(c.env), name)
    .first<{ token_hash: string | null; token: string | null }>();
  let tokenHash = previous?.token_hash ?? null,
    token = previous?.token ?? null;
  if (body.token !== undefined) {
    if (body.token === null || body.token === '') tokenHash = token = null;
    else {
      token = field(body, 'token', 512);
      if (token.length < 32) throw new ApiError('渠道 Token 至少 32 字符');
      tokenHash = await hashToken(token);
    }
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean')
    throw new ApiError('enabled 必须为布尔值');
  const serialized = JSON.stringify(config);
  const now = nowSeconds();
  await c.env.DB.prepare(
    `INSERT INTO channels(name,type,enabled,config_json,token_hash,token,created_at,updated_at,owner_id)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,name) DO UPDATE SET type=excluded.type,enabled=excluded.enabled,
    config_json=excluded.config_json,token_hash=excluded.token_hash,token=excluded.token,updated_at=excluded.updated_at`,
  )
    .bind(
      name,
      type,
      body.enabled === false ? 0 : 1,
      serialized,
      tokenHash,
      token,
      now,
      now,
      ownerId(c.env),
    )
    .run();
  return c.json({ success: true, data: { name, type } });
});

channelRoutes.patch('/channel', async (c) => {
  const body = await parseInput(c.req.raw);
  if (typeof body.enabled !== 'boolean') throw new ApiError('enabled 必须为布尔值');
  const result = await c.env.DB.prepare(
    'UPDATE channels SET enabled = ?, updated_at = ? WHERE name = ? AND owner_id=?',
  )
    .bind(
      body.enabled ? 1 : 0,
      nowSeconds(),
      channelName(c.req.query('name') ?? ''),
      ownerId(c.env),
    )
    .run();
  if (!result.meta.changes) throw new ApiError('渠道不存在', 404);
  return c.json({ success: true });
});

channelRoutes.delete('/channel', async (c) => {
  const name = channelName(c.req.query('name') ?? '');
  if (name === 'none') throw new ApiError('内置 none 渠道不可删除');
  const groups = await c.env.DB.prepare(
    "SELECT name FROM channels WHERE type='group' AND name<>? AND owner_id=?",
  )
    .bind(name, ownerId(c.env))
    .all<{ name: string }>();
  for (const row of groups.results)
    if ((await getChannel(c.env, row.name)).config.members?.some((m) => m.channel === name))
      throw new ApiError('渠道仍被群组引用，请先修改群组', 409);
  if (
    await c.env.DB.prepare('SELECT id FROM webhooks WHERE channel=? AND owner_id=? LIMIT 1')
      .bind(name, ownerId(c.env))
      .first()
  )
    throw new ApiError('渠道仍被 Webhook 引用，请先删除或修改 Webhook', 409);
  if ((await defaultChannel(c.env)) === name)
    throw new ApiError('渠道是默认推送渠道，请先在设置中更换', 409);
  const result = await c.env.DB.prepare(
    `DELETE FROM channels WHERE name=? AND owner_id=? AND NOT EXISTS
    (SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.channel_name=? AND m.owner_id=? AND d.status IN('pending','processing'))`,
  )
    .bind(name, ownerId(c.env), name, ownerId(c.env))
    .run();
  if (!result.meta.changes) {
    if (
      await c.env.DB.prepare('SELECT name FROM channels WHERE name=? AND owner_id=?')
        .bind(name, ownerId(c.env))
        .first()
    )
      throw new ApiError('渠道有未完成投递，暂不能删除', 409);
    throw new ApiError('渠道不存在', 404);
  }
  return c.json({ success: true });
});
