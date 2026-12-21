import { env } from 'cloudflare:workers';
import { SELF, createExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../../worker';
import { push, request, saveChannel } from './helpers';

describe('push API and authentication', () => {
  it('persists a synchronous none message and reports source-compatible status 2', async () => {
    const result = await push({ title: '构建成功', description: '测试正文' });
    expect(result.success).toBe(true);
    expect(result.status).toBe(2);
    const detail = await (
      await request(`/api/message/${result.uuid}`)
    ).json<{ data: { payload: { description: string }; deliveries: { status: string }[] } }>();
    expect(detail.data.payload.description).toBe('测试正文');
    expect(detail.data.deliveries[0]?.status).toBe('sent');
    const status = await (
      await request(
        `/api/message/status/${result.uuid}`,
        undefined,
        'test-push-token-00000000000000000000000000000',
      )
    ).json<{ data: number }>();
    expect(status.data).toBe(2);
  });

  it('accepts GET, Form POST, query token and original source aliases', async () => {
    const get = await SELF.fetch(
      `https://push.example.com/push/admin?desp=markdown&short=summary&openid=123&token=${'test-push-token-00000000000000000000000000000'}`,
    );
    expect(get.status).toBe(200);
    const { uuid } = await get.json<{ uuid: string }>();
    const row = await env.DB.prepare('SELECT payload FROM messages WHERE id = ?')
      .bind(uuid)
      .first<{ payload: string }>();
    expect(JSON.parse(row!.payload)).toMatchObject({
      content: 'markdown',
      description: 'summary',
      to: '123',
    });
    const form = await SELF.fetch(
      `https://push.example.com/push/admin?token=${'test-push-token-00000000000000000000000000000'}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'description=form+body',
      },
    );
    expect((await form.json<{ success: boolean }>()).success).toBe(true);
  });

  it('rejects missing/wrong tokens without creating messages; admin and push tokens are separate', async () => {
    for (const token of ['', 'wrong', env.ADMIN_PASSWORD]) {
      expect((await request('/push/admin', { description: 'blocked' }, token)).status).toBe(401);
    }
    expect(
      (await request('/api/channel', undefined, 'test-push-token-00000000000000000000000000000'))
        .status,
    ).toBe(401);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())?.n,
    ).toBe(0);
  });

  it('fails closed when deployment secrets are missing', async () => {
    const response = await worker.fetch(
      new Request('https://push.example.com/push/admin?description=hello'),
      { ...env, ADMIN_PASSWORD: '' },
      createExecutionContext(),
    );
    expect(response.status).toBe(503);
  });

  it('scopes channel tokens to one channel and its status, never management or unrelated messages', async () => {
    const scoped = 'channel-token-0000000000000000000000000000';
    await saveChannel('saved', 'none', {}, scoped);
    expect(
      (await (await request('/api/channel?name=saved')).json<{ data: { token: string } }>()).data
        .token,
    ).toBe(scoped);
    expect(await (await request('/api/channel')).text()).not.toContain(scoped);
    const response = await request(
      '/push/admin',
      { channel: 'saved', description: 'private' },
      scoped,
    );
    const { uuid } = await response.json<{ uuid: string }>();
    expect(response.status).toBe(200);
    expect(
      (await request('/push/admin', { channel: 'none', description: 'bad' }, scoped)).status,
    ).toBe(401);
    expect((await request('/api/channel', undefined, scoped)).status).toBe(401);
    expect((await request(`/api/message/${uuid}`, undefined, scoped)).status).toBe(401);
    expect((await request(`/api/message/status/${uuid}`, undefined, scoped)).status).toBe(200);
    const other = await push({ description: 'other' });
    expect((await request(`/api/message/status/${other.uuid}`, undefined, scoped)).status).toBe(
      401,
    );
    expect(
      (await request('/push/admin', { channel: 'saved', description: 'bad' }, 'wrong')).status,
    ).toBe(401);
  });

  it('validates malformed, oversized and empty inputs', async () => {
    expect(
      (
        await request(
          '/push/admin',
          { description: 123 },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(400);
    expect(
      (await request('/push/admin', {}, 'test-push-token-00000000000000000000000000000')).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/push/admin',
          { description: 'x', async: 'yes' },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/push/admin',
          { description: 'x', url: 'javascript:alert(1)' },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/push/admin',
          { content: 'x'.repeat(40000) },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(413);
    const malformed = await SELF.fetch('https://push.example.com/push/admin', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'test-push-token-00000000000000000000000000000'}`,
        'Content-Type': 'application/json',
      },
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(
      (
        await request(
          '/push/unknown',
          { description: 'x' },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(404);
  });
});

describe('channel configuration', () => {
  it('stores plaintext configuration and keeps it out of the channel list', async () => {
    await saveChannel('phone', 'bark', { secret: 'device-secret' });
    const row = await env.DB.prepare('SELECT config_json FROM channels WHERE name = ?')
      .bind('phone')
      .first<{ config_json: string }>();
    expect(JSON.parse(row!.config_json)).toMatchObject({ secret: 'device-secret' });
    const list = await (await request('/api/channel')).text();
    expect(list).toContain('phone');
    expect(list).not.toContain('device-secret');
    expect(list).not.toContain('config_json');
  });

  it('returns credential-like custom headers for editing and keeps them when saved empty', async () => {
    const url = 'https://hooks.example.com/notify';
    await saveChannel('hook', 'custom', {
      url,
      template: { text: '$content' },
      headers: [
        { name: 'Authorization', value: 'Bearer header-secret' },
        { name: 'Accept', value: 'application/json' },
      ],
    });
    const detail = await (await request('/api/channel?name=hook')).text();
    expect(JSON.parse(detail).data.config.headers).toEqual([
      { name: 'Authorization', value: 'Bearer header-secret' },
      { name: 'Accept', value: 'application/json' },
    ]);
    const saved = await request(
      '/api/channel?name=hook',
      {
        type: 'custom',
        preserve_secrets: true,
        config: {
          url: '',
          method: 'PUT',
          template: { text: '$content' },
          headers: [{ name: 'authorization', value: '' }],
        },
      },
      env.ADMIN_PASSWORD,
      'PUT',
    );
    expect(saved.status).toBe(200);
    const row = await env.DB.prepare('SELECT config_json FROM channels WHERE name = ?')
      .bind('hook')
      .first<{ config_json: string }>();
    expect(JSON.parse(row!.config_json)).toMatchObject({
      url,
      method: 'PUT',
      headers: [{ name: 'authorization', value: 'Bearer header-secret' }],
    });
  });

  it('rejects local/insecure endpoint URLs and unsupported types', async () => {
    for (const url of [
      'http://example.com',
      'https://127.0.0.1',
      'https://[::1]',
      'https://localhost',
      'https://x.internal',
      'https://name:pass@example.com',
      'https://example.com:8443',
    ]) {
      expect(
        (
          await request(
            '/api/channel?name=custom',
            { type: 'custom', config: { url, template: { text: '$content' } } },
            env.ADMIN_PASSWORD,
            'PUT',
          )
        ).status,
      ).toBe(400);
    }
    expect(
      (
        await request(
          '/api/channel?name=email',
          { type: 'email', config: {} },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/api/channel?name=none',
          { type: 'none', config: {} },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(400);
  });

  it('rejects disabled channels, missing members, nested groups, and mismatched group targets', async () => {
    await saveChannel('saved', 'none');
    await saveChannel('team', 'group', { members: [{ channel: 'saved' }] });
    expect(
      (
        await request(
          '/api/channel?name=nested',
          { type: 'group', config: { members: [{ channel: 'team' }] } },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await request(
          '/api/channel?name=missing',
          { type: 'group', config: { members: [{ channel: 'unknown' }] } },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          '/push/admin',
          { channel: 'team', description: 'x', to: 'one|two' },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(400);
    await request('/api/channel?name=saved', { enabled: false }, env.ADMIN_PASSWORD, 'PATCH');
    expect(
      (
        await request(
          '/push/admin',
          { channel: 'saved', description: 'x' },
          'test-push-token-00000000000000000000000000000',
        )
      ).status,
    ).toBe(400);
  });
});
