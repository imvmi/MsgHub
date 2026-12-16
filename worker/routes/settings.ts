import { Hono } from 'hono';
import { channelName } from '../channels/config';
import { ApiError } from '../errors';
import { ownerId } from '../identity';
import { field, parseInput } from '../input';
import { type AppEnv } from '../types';
import type { Envelope, Settings } from '../../shared/api';

export const settingsRoutes = new Hono<{ Bindings: AppEnv }>();

settingsRoutes.get('/settings', async (c) => {
  const row = await c.env.DB.prepare(
    'SELECT retention_days,default_channel FROM user_settings WHERE user_id=?',
  )
    .bind(ownerId(c.env))
    .first<{ retention_days: number; default_channel: string }>();
  return c.json({
    success: true,
    data: {
      retention_days: row?.retention_days ?? 0,
      default_channel: row?.default_channel || 'none',
    },
  } satisfies Envelope<Settings>);
});
// Accepts retention_days and/or default_channel; omitted fields keep their current value.
settingsRoutes.put('/settings', async (c) => {
  const body = await parseInput(c.req.raw),
    days = body.retention_days;
  if (days === undefined && body.default_channel === undefined)
    throw new ApiError('没有需要保存的设置');
  if (
    days !== undefined &&
    (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > 3650)
  )
    throw new ApiError('保留天数需为 0–3650 的整数，0 表示永久保留');
  let channel: string | null = null;
  if (body.default_channel !== undefined) {
    channel = channelName(field(body, 'default_channel', 256));
    if (
      channel !== 'none' &&
      !(await c.env.DB.prepare('SELECT 1 FROM channels WHERE name=? AND owner_id=?')
        .bind(channel, ownerId(c.env))
        .first())
    )
      throw new ApiError('默认渠道不存在', 404);
  }
  await c.env.DB.prepare(
    `INSERT INTO user_settings(user_id,retention_days,default_channel) VALUES(?,COALESCE(?,0),COALESCE(?,'none'))
    ON CONFLICT(user_id) DO UPDATE SET retention_days=COALESCE(?,retention_days),default_channel=COALESCE(?,default_channel)`,
  )
    .bind(ownerId(c.env), days ?? null, channel, days ?? null, channel)
    .run();
  return c.json({ success: true });
});
