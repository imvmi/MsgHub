import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { request } from './helpers';
import { hashToken } from '../../worker/security';

const origin = 'https://push.example.com';
const config = {
  name: 'GET callback',
  channel: 'none',
  extract_rule: { event: 'event', text: 'message', count: 'count' },
  condition_rule: [
    { when: [{ field: 'count', op: 'gte', value: 2 }], set: { text: '{{event}}: {{text}}' } },
  ],
  construct_rule: { title: '$event', description: '{{text}}', content: '数量：$count' },
};
const input = { event: '部署完成', message: '中文 + & = ? # /\n第二行', count: '2' };
async function create(extra: Record<string, unknown> = {}) {
  const response = await request('/api/webhook', { ...config, ...extra });
  expect(response.status).toBe(200);
  return (await response.json<{ data: { id: string; path: string; token?: string } }>()).data;
}
function get(
  path: string,
  params: Record<string, string> = input,
  headers: Record<string, string> = {},
) {
  return SELF.fetch(`${origin}${path}?${new URLSearchParams(params)}`, { headers });
}
async function payload(uuid: string) {
  const row = await env.DB.prepare('SELECT payload FROM messages WHERE id=?')
    .bind(uuid)
    .first<{ payload: string }>();
  return JSON.parse(row!.payload);
}
async function messageCount() {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())!.n;
}

describe('inbound Webhook GET', () => {
  it.each([false, true])(
    'matches POST extraction, conditions and templates (v2=%s)',
    async (v2) => {
      const hook = await create({
        construct_rule: { ...config.construct_rule, ...(v2 ? { $version: 2 } : {}) },
      });
      const response = await get(hook.path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      const result = await response.json<{ uuid: string; queued: boolean }>();
      expect(result.queued).toBe(true);
      expect(await payload(result.uuid)).toMatchObject({
        title: input.event,
        description: `${input.event}: ${input.message}`,
        content: '数量：2',
      });
      const post = await request(hook.path, input, '');
      expect(post.status).toBe(200);
      expect(await payload((await post.json<{ uuid: string }>()).uuid)).toEqual(
        await payload(result.uuid),
      );
    },
  );

  it('uses the last duplicate value, preserves strings and leaves unmatched conditions unchanged', async () => {
    const hook = await create();
    const response = await SELF.fetch(
      `${origin}${hook.path}?event=test&message=first&message=%24event+%7B%7Bevent%7D%7D&count=01`,
    );
    expect(response.status).toBe(200);
    expect(await payload((await response.json<{ uuid: string }>()).uuid)).toMatchObject({
      description: '$event {{event}}',
      content: '数量：01',
    });
  });

  it('requires the independent Bearer token and respects rotation, disabled hooks and disabled owners', async () => {
    const hook = await create({ auth_required: true });
    expect((await get(hook.path)).status).toBe(401);
    expect((await get(hook.path, { ...input, token: hook.token! })).status).toBe(401);
    expect(
      (await get(hook.path, input, { Authorization: `Bearer ${env.ADMIN_PASSWORD}` })).status,
    ).toBe(401);
    expect((await get(hook.path, input, { Authorization: `Bearer ${hook.token}` })).status).toBe(
      200,
    );
    const rotated = await (
      await request(`${hook.path.replace('/webhook/', '/api/webhook/')}/rotate`, {})
    ).json<{ data: { token: string } }>();
    expect((await get(hook.path, input, { Authorization: `Bearer ${hook.token}` })).status).toBe(
      401,
    );
    const headers = { Authorization: `Bearer ${rotated.data.token}` };
    expect((await get(hook.path, input, headers)).status).toBe(200);
    await request(`/api/webhook/${hook.id}`, { enabled: false }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await get(hook.path, input, headers)).status).toBe(403);
    await request(`/api/webhook/${hook.id}`, { enabled: true }, env.ADMIN_PASSWORD, 'PATCH');
    await env.DB.prepare("UPDATE users SET enabled=0 WHERE id='owner'").run();
    expect((await get(hook.path, input, headers)).status).toBe(403);
    expect(await messageCount()).toBe(2);
  });

  it('deduplicates retries and rejects changed messages with the same idempotency key', async () => {
    const hook = await create(),
      headers = { 'Idempotency-Key': 'get-event-1' };
    const first = await get(hook.path, input, headers);
    expect(first.status).toBe(200);
    const result = await first.json<{ uuid: string }>();
    expect((await (await get(hook.path, input, headers)).json<{ uuid: string }>()).uuid).toBe(
      result.uuid,
    );
    expect((await get(hook.path, { ...input, message: 'changed' }, headers)).status).toBe(409);
    expect(await messageCount()).toBe(1);
  });

  it('rejects unsupported methods, missing fields and invalid numeric conditions without creating messages', async () => {
    const hook = await create();
    for (const method of ['HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
      const response = await SELF.fetch(`${origin}${hook.path}?${new URLSearchParams(input)}`, {
        method,
      });
      expect(response.status).toBe(405);
      expect(response.headers.get('Allow')).toBe('GET, POST');
    }
    const missing = await get(hook.path, { event: 'test' });
    expect(missing.status).toBe(400);
    expect((await missing.json<{ message: string }>()).message).toContain('缺少提取字段');
    expect((await get(hook.path, { ...input, count: 'not-a-number' })).status).toBe(400);
    expect((await get(hook.path, { ...input, message: 'x'.repeat(17000) })).status).toBe(400);
    expect(await messageCount()).toBe(0);
  });

  it('shares the per-hook rate limit with POST', async () => {
    const hook = await create();
    // Seed both windows so a minute rollover cannot reset the quota mid-test.
    const minute = Math.floor(Date.now() / 60000);
    for (const bucket of [minute, minute + 1]) {
      const key = await hashToken(`webhook:${hook.id}:${bucket}`);
      await env.DB.prepare('INSERT INTO rate_limits(key,count,expires_at) VALUES(?,60,?)')
        .bind(key, (bucket + 1) * 60)
        .run();
    }
    expect((await get(hook.path)).status).toBe(429);
    expect((await request(hook.path, input, '')).status).toBe(429);
    expect(await messageCount()).toBe(0);
  });
});
