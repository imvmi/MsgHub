import { activeUser, asActor, ownerId } from './identity';
import { getChannel } from './channels/config';
import { sendChannel } from './channels/send';
import { ApiError, DeliveryError } from './errors';
import type { AppEnv, DeliveryRow, MessageRow, PushPayload, QueueJob } from './types';
import { hashToken } from './security';

const MAX_ATTEMPTS = 4;
const LEASE_SECONDS = 60;
export const nowSeconds = () => Math.floor(Date.now() / 1000);

export async function refreshMessageStatus(env: AppEnv, id: string): Promise<void> {
  // Calculate inside one SQL statement: concurrent completions cannot overwrite
  // a newer aggregate with a previously-read, stale snapshot.
  await env.DB.prepare(
    `UPDATE messages SET status = CASE
    WHEN EXISTS(SELECT 1 FROM deliveries WHERE message_id = messages.id AND status IN ('pending','processing'))
      THEN CASE WHEN async = 1 THEN 4 ELSE 1 END
    WHEN EXISTS(SELECT 1 FROM deliveries WHERE message_id = messages.id AND status = 'failed') THEN 3
    ELSE 2 END WHERE id = ?`,
  )
    .bind(id)
    .run();
}

export async function createMessage(
  env: AppEnv,
  payload: PushPayload,
  channel: string,
  asynchronous: boolean,
  targets: { channel: string; to: string }[],
  requestKey?: string,
): Promise<{ id: string; deliveryIds: string[]; duplicate: boolean }> {
  const id = crypto.randomUUID();
  const now = nowSeconds();
  const deliveryIds = targets.map(() => crypto.randomUUID());
  const fingerprint = requestKey
    ? await hashToken(JSON.stringify({ payload, channel, asynchronous, targets }))
    : null;
  const key = requestKey
    ? await hashToken(
        ownerId(env) === 'owner' ? requestKey : JSON.stringify([ownerId(env), requestKey]),
      )
    : null;
  const existing = async () => {
    const row = await env.DB.prepare(
      'SELECT id,request_hash FROM messages WHERE request_key=? AND owner_id=?',
    )
      .bind(key, ownerId(env))
      .first<{ id: string; request_hash: string }>();
    if (!row) return null;
    if (row.request_hash !== fingerprint)
      throw new ApiError('相同 Idempotency-Key 不能用于不同消息', 409);
    return { id: row.id, deliveryIds: [], duplicate: true };
  };
  if (key) {
    const previous = await existing();
    if (previous) return previous;
  }
  const statements = [
    env.DB.prepare(
      'INSERT INTO messages(id,channel,payload,async,status,created_at,request_key,request_hash,owner_id) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND enabled=1)',
    ).bind(
      id,
      channel,
      JSON.stringify(payload),
      asynchronous ? 1 : 0,
      asynchronous ? 4 : 1,
      now,
      key,
      fingerprint,
      ownerId(env),
      ownerId(env),
    ),
  ];
  for (const [index, target] of targets.entries())
    statements.push(
      env.DB.prepare(
        'INSERT INTO deliveries(id,message_id,channel_name,target,updated_at) VALUES(?,?,?,?,?)',
      ).bind(deliveryIds[index], id, target.channel, target.to, now),
    );
  try {
    await env.DB.batch(statements);
  } catch (error) {
    if (key) {
      const previous = await existing();
      if (previous) return previous;
    }
    throw error;
  }
  return { id, deliveryIds, duplicate: false };
}

// null = terminal or another consumer already owns the lease; number = retry delay.
export async function runDelivery(env: AppEnv, id: string): Promise<number | null> {
  const now = nowSeconds();
  const token = crypto.randomUUID();
  const current = await env.DB.prepare('SELECT * FROM deliveries WHERE id = ?')
    .bind(id)
    .first<DeliveryRow>();
  if (!current) return null;
  if (current.status === 'sent' || current.status === 'failed') {
    await refreshMessageStatus(env, current.message_id);
    return null;
  }
  if (current.status === 'processing' && current.lease_until > now)
    return current.lease_until - now;
  if (current.next_attempt_at > now) return current.next_attempt_at - now;
  if (current.attempts >= MAX_ATTEMPTS) {
    await env.DB.prepare(
      `UPDATE deliveries SET status = 'failed', error = '达到发送尝试上限，最后一次结果可能不确定',
      updated_at = ?, lease_token = NULL WHERE id = ? AND attempts >= ? AND lease_until <= ? AND status IN ('pending','processing')`,
    )
      .bind(now, id, MAX_ATTEMPTS, now)
      .run();
    await refreshMessageStatus(env, current.message_id);
    return null;
  }
  const claimed = await env.DB.prepare(
    `UPDATE deliveries SET status = 'processing', attempts = attempts + 1,
    lease_until = ?, lease_token = ?, updated_at = ?
    WHERE id = ? AND attempts < ? AND next_attempt_at <= ?
      AND (status = 'pending' OR (status = 'processing' AND lease_until <= ?)) RETURNING *`,
  )
    .bind(now + LEASE_SECONDS, token, now, id, MAX_ATTEMPTS, now, now)
    .first<DeliveryRow>();
  if (!claimed) return LEASE_SECONDS;
  const message = await env.DB.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(claimed.message_id)
    .first<MessageRow>();
  if (!message) throw new Error('Missing parent message');
  let failure: DeliveryError | null = null;
  try {
    const deliveryEnv = { ...env, ACTOR: asActor(env, await activeUser(env, message.owner_id)) };
    const channel = await getChannel(deliveryEnv, claimed.channel_name);
    if (!channel.enabled) throw new DeliveryError('渠道已禁用');
    if (channel.type === 'group') throw new DeliveryError('子投递渠道已被改为群组');
    const payload = JSON.parse(message.payload) as PushPayload;
    await sendChannel(channel, { ...payload, to: claimed.target }, deliveryEnv, id, message.id);
  } catch (error) {
    if (error instanceof DeliveryError) failure = error;
    else if (error instanceof ApiError && error.status < 500)
      failure = new DeliveryError(error.message);
    else throw error; // Infrastructure failure: leave lease for recovery, don't mark delivered.
  }
  const retry = !!failure?.retryable && message.async === 1 && claimed.attempts < MAX_ATTEMPTS;
  const delay = failure ? Math.max(failure.retryAfter, 30 * 2 ** (claimed.attempts - 1)) : 0;
  await env.DB.prepare(
    `UPDATE deliveries SET status = ?, error = ?, next_attempt_at = ?,
    lease_until = 0, lease_token = NULL, updated_at = ? WHERE id = ? AND lease_token = ?`,
  )
    .bind(
      failure ? (retry ? 'pending' : 'failed') : 'sent',
      failure?.message ?? null,
      retry ? nowSeconds() + delay : 0,
      nowSeconds(),
      id,
      token,
    )
    .run();
  await refreshMessageStatus(env, claimed.message_id);
  return retry ? delay : null;
}

export async function enqueueDeliveries(env: AppEnv, ids: string[]): Promise<boolean> {
  if (!ids.length) return true;
  try {
    await env.DELIVERY_QUEUE.sendBatch(ids.map((deliveryId) => ({ body: { deliveryId } })));
    // If this write fails after send, a later scan can enqueue duplicates; leases
    // and terminal status checks protect already completed deliveries.
    await env.DB.batch(
      ids.map((id) =>
        env.DB.prepare('UPDATE deliveries SET last_enqueued_at = ? WHERE id = ?').bind(
          nowSeconds(),
          id,
        ),
      ),
    );
    return true;
  } catch {
    console.warn(JSON.stringify({ event: 'outbox_dispatch_deferred', count: ids.length }));
    return false;
  }
}

export async function recoverOutbox(env: AppEnv): Promise<void> {
  const now = nowSeconds();
  // Sync requests aren't automatically re-sent after an interrupted invocation.
  const stale = await env.DB.prepare(
    `SELECT DISTINCT d.message_id FROM deliveries d JOIN messages m ON m.id = d.message_id
    WHERE m.async = 0 AND d.status IN ('pending','processing') AND d.updated_at < ? AND d.lease_until <= ? LIMIT 100`,
  )
    .bind(now - 180, now)
    .all<{ message_id: string }>();
  for (const row of stale.results) {
    await env.DB.prepare(
      `UPDATE deliveries SET status = 'failed', error = '同步请求中断，投递结果可能不确定', lease_token = NULL
      WHERE message_id = ? AND status IN ('pending','processing') AND updated_at < ? AND lease_until <= ?`,
    )
      .bind(row.message_id, now - 180, now)
      .run();
    await refreshMessageStatus(env, row.message_id);
  }
  const ready = await env.DB.prepare(
    `SELECT d.id FROM deliveries d JOIN messages m ON m.id = d.message_id
    WHERE m.async = 1 AND d.last_enqueued_at <= ? AND
      ((d.status = 'pending' AND d.next_attempt_at <= ?) OR (d.status = 'processing' AND d.lease_until <= ?))
    ORDER BY d.updated_at ASC LIMIT 100`,
  )
    .bind(now - 120, now, now)
    .all<{ id: string }>();
  await enqueueDeliveries(
    env,
    ready.results.map((row) => row.id),
  );
  // Repair aggregates after a crash between a delivery update and aggregate update.
  const unfinished = await env.DB.prepare(
    `SELECT id FROM messages WHERE status IN (1,4) AND NOT EXISTS
    (SELECT 1 FROM deliveries WHERE message_id = messages.id AND status IN ('pending','processing')) LIMIT 100`,
  ).all<{ id: string }>();
  for (const row of unfinished.results) await refreshMessageStatus(env, row.id);
}

export async function consumeQueue(batch: MessageBatch<QueueJob>, env: AppEnv): Promise<void> {
  // Bound outgoing concurrency: each message may perform one external request.
  for (const message of batch.messages) {
    if (!message.body || typeof message.body.deliveryId !== 'string') {
      message.ack();
      continue;
    }
    try {
      const retry = await runDelivery(env, message.body.deliveryId);
      if (retry !== null) message.retry({ delaySeconds: retry });
      else message.ack();
    } catch {
      console.error(
        JSON.stringify({
          event: 'delivery_infrastructure_error',
          deliveryId: message.body.deliveryId,
        }),
      );
      message.retry({ delaySeconds: LEASE_SECONDS });
    }
  }
}
