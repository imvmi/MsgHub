import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { request } from './helpers';

const rules = {
  extract_rule: { service: 'service', items: 'items' },
  condition_rule: [],
  construct_rule: {
    $version: 2,
    title: '{{service}}',
    content: '{{#each items}}- {{item.name}}：{{item.status}}\n{{else}}暂无项目{{/each}}',
  },
};
const input = {
  service: '订单服务',
  items: [
    { name: '数据库', status: '正常' },
    { name: '缓存', status: '正常' },
  ],
};
const origin = 'https://push.example.com';

describe('Webhook preview and persisted list templates', () => {
  it('previews without saving or sending and produces the same payload on a real trigger', async () => {
    const preview = await request('/api/webhook-preview', { ...rules, input });
    expect(preview.status).toBe(200);
    const result = await preview.json<{ data: Record<string, string> }>();
    expect(result.data).toMatchObject({
      title: '订单服务',
      content: '- 数据库：正常\n- 缓存：正常\n',
      render_mode: 'markdown',
    });
    for (const table of ['messages', 'deliveries', 'webhooks'])
      expect(
        (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n,
      ).toBe(0);
    const created = await request('/api/webhook', { name: 'list', channel: 'none', ...rules });
    expect(created.status).toBe(200);
    const { data } = await created.json<{ data: { path: string; id: string } }>();
    const list = await (
      await request('/api/webhook')
    ).json<{ data: { construct_rule: string }[] }>();
    expect(JSON.parse(list.data[0]!.construct_rule)).toEqual(rules.construct_rule);
    const response = await SELF.fetch(origin + data.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'list-event' },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(200);
    const message = await response.json<{ uuid: string }>();
    const stored = await env.DB.prepare('SELECT payload FROM messages WHERE id=?')
      .bind(message.uuid)
      .first<{ payload: string }>();
    expect(JSON.parse(stored!.payload)).toEqual(result.data);
    const again = await SELF.fetch(origin + data.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'list-event' },
      body: JSON.stringify(input),
    });
    expect((await again.json<{ uuid: string }>()).uuid).toBe(message.uuid);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())!.n,
    ).toBe(1);
    expect(
      (
        await request(
          `/api/webhook/${data.id}`,
          { name: 'list', channel: 'none', ...rules },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(200);
    const updated = await (
      await request('/api/webhook')
    ).json<{ data: { construct_rule: string }[] }>();
    expect(JSON.parse(updated.data[0]!.construct_rule).$version).toBe(2);
  });
  it('previews legacy templates and empty-list fallback without needing a channel', async () => {
    const legacy = await request('/api/webhook-preview', {
      extract_rule: { text: 'text' },
      construct_rule: { content: '$text' },
      input: { text: '$text {{text}}' },
    });
    expect((await legacy.json<{ data: { content: string } }>()).data.content).toBe(
      '$text {{text}}',
    );
    const empty = await request('/api/webhook-preview', {
      ...rules,
      input: { ...input, items: [] },
    });
    expect((await empty.json<{ data: { content: string } }>()).data.content).toBe('暂无项目');
  });
  it('rejects unauthenticated previews and cross-origin writes', async () => {
    expect(
      (
        await SELF.fetch(origin + '/api/webhook-preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...rules, input }),
        })
      ).status,
    ).toBe(401);
    // Session cookies are subject to the existing shared Origin/CSRF checks.
    const { hashToken } = await import('../../worker/security');
    const token = 'preview-session';
    await env.DB.prepare(
      'INSERT INTO sessions(token_hash,expires_at,admin_fingerprint,user_id,auth_version) VALUES(?,?,?,?,?)',
    )
      .bind(
        await hashToken(token),
        Math.floor(Date.now() / 1000) + 3600,
        await hashToken(env.ADMIN_PASSWORD),
        'owner',
        0,
      )
      .run();
    const attempts: Record<string, string>[] = [
      { Cookie: `mp_session=${token}` },
      { Cookie: `mp_session=${token}`, Origin: 'https://evil.example' },
    ];
    for (const headers of attempts) {
      expect(
        (
          await SELF.fetch(origin + '/api/webhook-preview', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...rules, input }),
          })
        ).status,
      ).toBe(403);
    }
  });
  it('returns useful validation failures without creating partial messages', async () => {
    const cases: [unknown, number, string][] = [
      [{ ...rules, input: { ...input, items: [{}] } }, 400, '第 1 项缺少字段'],
      [{ ...rules, input: { ...input, items: 'not an array' } }, 400, '必须为数组'],
      [{ ...rules, input: [] }, 400, '请求必须为对象'],
      [
        { ...rules, construct_rule: { $version: 2, content: '{{#each items}}' }, input },
        400,
        '缺少 {{/each}}',
      ],
      [
        {
          ...rules,
          construct_rule: { $version: 2, content: '{{#each items}}{{item}}{{/each}}' },
          input: { ...input, items: [] },
        },
        400,
        '至少填写一项',
      ],
      [
        { ...rules, input: { ...input, items: Array(101).fill({ name: 'a', status: 'ok' }) } },
        413,
        '100 项',
      ],
      [
        {
          ...rules,
          input: { ...input, items: Array(100).fill({ name: '中'.repeat(55), status: 'ok' }) },
        },
        413,
        '16384',
      ],
      [{ ...rules, input: { text: 'x'.repeat(32768) } }, 413, '示例请求超过'],
    ];
    for (const [body, status, error] of cases) {
      const response = await request('/api/webhook-preview', body);
      expect(response.status).toBe(status);
      expect((await response.json<{ message: string }>()).message).toContain(error);
    }
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())!.n,
    ).toBe(0);
  });
  it('caps preview request size and limits previews per account', async () => {
    const huge = await request('/api/webhook-preview', { padding: 'x'.repeat(98304) });
    expect(huge.status).toBe(413);
    await env.DB.prepare('DELETE FROM rate_limits').run();
    for (let i = 0; i < 60; i++)
      expect((await request('/api/webhook-preview', { ...rules, input })).status).toBe(200);
    expect((await request('/api/webhook-preview', { ...rules, input })).status).toBe(429);
  });
});
