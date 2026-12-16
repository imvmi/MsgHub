import { resolveTargets } from './channels/config';
import { createMessage, enqueueDeliveries, runDelivery } from './delivery';
import { ApiError } from './errors';
import type { AppEnv, Channel, PushPayload } from './types';

export function idempotencyKey(request: Request, scope: string): string | undefined {
  const key = request.headers.get('Idempotency-Key');
  if (!key) return undefined;
  if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(key))
    throw new ApiError('Idempotency-Key 需为 1–128 位字母、数字或 _ . : -');
  // Keep existing keys stable; encode newly allowed colons in names unambiguously.
  return scope.includes(':', scope.indexOf(':') + 1)
    ? JSON.stringify([scope, key])
    : `${scope}:${key}`;
}
export async function submit(
  env: AppEnv,
  channel: Channel,
  payload: PushPayload,
  async: boolean,
  key?: string,
) {
  const targets = await resolveTargets(env, channel, payload.to);
  const message = await createMessage(env, payload, channel.name, async, targets, key);
  if (message.duplicate) {
    const row = await env.DB.prepare('SELECT status FROM messages WHERE id=?')
      .bind(message.id)
      .first<{ status: number }>();
    return {
      success: row?.status !== 3,
      message: '已返回相同请求的消息记录',
      uuid: message.id,
      status: row?.status,
      duplicate: true,
    };
  }
  if (async) {
    const queued = await enqueueDeliveries(env, message.deliveryIds);
    return {
      success: true,
      message: queued ? '' : '消息已保存，等待定时任务补充入队',
      uuid: message.id,
      status: 4,
      queued,
    };
  }
  for (const id of message.deliveryIds) await runDelivery(env, id);
  const row = await env.DB.prepare('SELECT status FROM messages WHERE id=?')
    .bind(message.id)
    .first<{ status: number }>();
  return {
    success: row?.status === 2,
    message: row?.status === 2 ? '' : '部分或全部渠道发送失败，请查询投递状态',
    uuid: message.id,
    status: row?.status,
  };
}
