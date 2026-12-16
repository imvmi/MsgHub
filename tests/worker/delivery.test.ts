import { env } from 'cloudflare:workers';
import { createExecutionContext, createMessageBatch, getQueueResult } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import worker from '../../worker';
import {
  consumeQueue,
  createMessage,
  enqueueDeliveries,
  nowSeconds,
  recoverOutbox,
  runDelivery,
} from '../../worker/delivery';
import type { DeliveryRow, PushPayload, QueueJob } from '../../worker/types';
import { push, request, saveChannel } from './helpers';
import { expectHttp, mockFetch } from './network';

const payload: PushPayload = {
  title: 'test',
  description: 'hello',
  content: '',
  url: '',
  to: '',
  render_mode: 'markdown',
};

async function getDelivery(id: string) {
  return (await env.DB.prepare('SELECT * FROM deliveries WHERE id = ?')
    .bind(id)
    .first<DeliveryRow>())!;
}

function queueEnv(fails = false) {
  const sendBatch = fails
    ? vi.fn().mockRejectedValue(new Error('unavailable'))
    : vi.fn().mockResolvedValue({ metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } });
  return {
    environment: { ...env, DELIVERY_QUEUE: { ...env.DELIVERY_QUEUE, sendBatch } },
    sendBatch,
  };
}

describe('durable delivery and retries', () => {
  it('persists an async message before attempting enqueue and returns its UUID', async () => {
    const { environment, sendBatch } = queueEnv();
    const response = await worker.fetch(
      new Request('https://push.example.com/push/admin', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${'test-push-token-00000000000000000000000000000'}`,
        },
        body: JSON.stringify({ description: 'async', async: true }),
      }),
      environment,
      createExecutionContext(),
    );
    const result = await response.json<{ uuid: string; status: number; queued: boolean }>();
    expect(result).toMatchObject({ status: 4, queued: true });
    expect(sendBatch).toHaveBeenCalledOnce();
    const messages = sendBatch.mock.calls[0]![0];
    expect(messages).toHaveLength(1);
    expect(Object.keys(messages[0].body)).toEqual(['deliveryId']);
    expect((await getDelivery(messages[0].body.deliveryId)).message_id).toBe(result.uuid);
  });

  it('repeated and concurrent delivery only sends an already completed message once', async () => {
    await saveChannel('phone', 'bark', { secret: 'device' });
    const created = await createMessage(env, payload, 'phone', true, [
      { channel: 'phone', to: '' },
    ]);
    expectHttp('https://api.day.app/device', 200, { code: 200 });
    await Promise.all([
      runDelivery(env, created.deliveryIds[0]!),
      runDelivery(env, created.deliveryIds[0]!),
    ]);
    await runDelivery(env, created.deliveryIds[0]!);
    expect(mockFetch).toHaveBeenCalledOnce();
    expect(await getDelivery(created.deliveryIds[0]!)).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
  });

  it('retries transient failures without resending successful group members', async () => {
    await saveChannel('phone', 'bark', { secret: 'device' });
    await saveChannel('hook', 'custom', {
      url: 'https://hooks.example.com/notify',
      template: { text: '$description' },
    });
    await saveChannel('team', 'group', { members: [{ channel: 'phone' }, { channel: 'hook' }] });
    const created = await createMessage(env, payload, 'team', true, [
      { channel: 'phone', to: '' },
      { channel: 'hook', to: '' },
    ]);
    expectHttp('https://api.day.app/device', 200, { code: 200 });
    expectHttp('https://hooks.example.com/notify', 503, 'temporary');
    await runDelivery(env, created.deliveryIds[0]!);
    expect(await runDelivery(env, created.deliveryIds[1]!)).toBe(30);
    expect(await getDelivery(created.deliveryIds[1]!)).toMatchObject({
      status: 'pending',
      attempts: 1,
    });
    expect(await runDelivery(env, created.deliveryIds[1]!)).toBeGreaterThan(0); // Backoff respected.
    await env.DB.prepare('UPDATE deliveries SET next_attempt_at = 0 WHERE id = ?')
      .bind(created.deliveryIds[1])
      .run();
    expectHttp('https://hooks.example.com/notify', 200, 'ok');
    await runDelivery(env, created.deliveryIds[0]!);
    await runDelivery(env, created.deliveryIds[1]!);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(
      (
        await env.DB.prepare('SELECT status FROM messages WHERE id = ?')
          .bind(created.id)
          .first<{ status: number }>()
      )?.status,
    ).toBe(2);
  });

  it('records synchronous group partial failures independently without automatic retries', async () => {
    await saveChannel('phone', 'bark', { secret: 'device' });
    await saveChannel('hook', 'custom', {
      url: 'https://hooks.example.com/notify',
      template: { text: '$description' },
    });
    await saveChannel('team', 'group', { members: [{ channel: 'phone' }, { channel: 'hook' }] });
    expectHttp('https://api.day.app/device', 200, { code: 200 });
    expectHttp('https://hooks.example.com/notify', 503, 'temporary');
    const result = await push({ channel: 'team', description: 'test' });
    expect(result).toMatchObject({ success: false, status: 3 });
    const detail = await (
      await request(`/api/message/${result.uuid}`)
    ).json<{ data: { deliveries: DeliveryRow[] } }>();
    expect(detail.data.deliveries.map((d) => d.status).sort()).toEqual(['failed', 'sent']);
  });

  it('makes permanent business errors terminal and caps transient sends at four attempts', async () => {
    await saveChannel('phone', 'bark', { secret: 'device' });
    const created = await createMessage(env, payload, 'phone', true, [
      { channel: 'phone', to: '' },
    ]);
    const id = created.deliveryIds[0]!;
    for (let attempt = 1; attempt <= 4; attempt++) {
      expectHttp('https://api.day.app/device', 503, 'temporary');
      await runDelivery(env, id);
      await env.DB.prepare('UPDATE deliveries SET next_attempt_at = 0 WHERE id = ?').bind(id).run();
    }
    expect(await getDelivery(id)).toMatchObject({ status: 'failed', attempts: 4 });
    await runDelivery(env, id);
    expect(mockFetch).toHaveBeenCalledTimes(4);
    const permanent = await createMessage(env, payload, 'phone', true, [
      { channel: 'phone', to: '' },
    ]);
    expectHttp('https://api.day.app/device', 200, { code: 400 });
    expect(await runDelivery(env, permanent.deliveryIds[0]!)).toBeNull();
    expect(await getDelivery(permanent.deliveryIds[0]!)).toMatchObject({
      status: 'failed',
      attempts: 1,
    });
  });

  it('recovers an expired lease but never takes over an active sender', async () => {
    const created = await createMessage(env, payload, 'none', true, [{ channel: 'none', to: '' }]);
    const id = created.deliveryIds[0]!;
    await env.DB.prepare(
      "UPDATE deliveries SET status='processing', attempts=1, lease_until=?, lease_token='previous' WHERE id=?",
    )
      .bind(nowSeconds() + 60, id)
      .run();
    expect(await runDelivery(env, id)).toBeGreaterThan(0);
    expect((await getDelivery(id)).attempts).toBe(1);
    await env.DB.prepare('UPDATE deliveries SET lease_until=0 WHERE id=?').bind(id).run();
    await runDelivery(env, id);
    expect(await getDelivery(id)).toMatchObject({ status: 'sent', attempts: 2, lease_token: null });
  });

  it('retains an outbox record when enqueue fails and the cron re-enqueues it', async () => {
    const created = await createMessage(env, payload, 'none', true, [{ channel: 'none', to: '' }]);
    const broken = queueEnv(true);
    expect(await enqueueDeliveries(broken.environment, created.deliveryIds)).toBe(false);
    expect((await getDelivery(created.deliveryIds[0]!)).last_enqueued_at).toBe(0);
    const healthy = queueEnv();
    await recoverOutbox(healthy.environment);
    expect(healthy.sendBatch).toHaveBeenCalledWith([
      { body: { deliveryId: created.deliveryIds[0] } },
    ]);
    await recoverOutbox(healthy.environment);
    expect(healthy.sendBatch).toHaveBeenCalledOnce();
  });

  it('repairs a lost aggregate update and marks abandoned sync requests without resending them', async () => {
    const created = await createMessage(env, payload, 'none', true, [{ channel: 'none', to: '' }]);
    await env.DB.prepare("UPDATE deliveries SET status='sent' WHERE id=?")
      .bind(created.deliveryIds[0])
      .run();
    const sync = await createMessage(env, payload, 'none', false, [{ channel: 'none', to: '' }]);
    await env.DB.prepare('UPDATE deliveries SET updated_at=0 WHERE id=?')
      .bind(sync.deliveryIds[0])
      .run();
    const healthy = queueEnv();
    await recoverOutbox(healthy.environment);
    expect(
      (
        await env.DB.prepare('SELECT status FROM messages WHERE id=?')
          .bind(created.id)
          .first<{ status: number }>()
      )?.status,
    ).toBe(2);
    expect(await getDelivery(sync.deliveryIds[0]!)).toMatchObject({
      status: 'failed',
      attempts: 0,
    });
    expect(healthy.sendBatch).not.toHaveBeenCalled();
  });

  it('acknowledges successful queue jobs and explicitly retries transient failures', async () => {
    await saveChannel('phone', 'bark', { secret: 'device' });
    const created = await createMessage(env, payload, 'phone', true, [
      { channel: 'phone', to: '' },
    ]);
    const ctx = createExecutionContext();
    const batch = createMessageBatch<QueueJob>('msghub-delivery', [
      {
        id: 'q1',
        timestamp: new Date(),
        attempts: 1,
        body: { deliveryId: created.deliveryIds[0]! },
      },
    ]);
    const retry = vi.spyOn(batch.messages[0]!, 'retry');
    expectHttp('https://api.day.app/device', 429, 'slow down');
    await consumeQueue(batch, env);
    const result = await getQueueResult(batch, ctx);
    expect(result.retryMessages).toEqual([{ msgId: 'q1' }]);
    // The current test helper omits per-message delay in getQueueResult().
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    const second = createMessageBatch<QueueJob>('msghub-delivery', [
      { id: 'q2', timestamp: new Date(), attempts: 1, body: { deliveryId: 'nonexistent' } },
    ]);
    await consumeQueue(second, env);
    const ack = await getQueueResult(second, createExecutionContext());
    expect(ack.explicitAcks).toContain('q2');
  });
});
