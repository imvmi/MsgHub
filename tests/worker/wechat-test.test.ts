import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { sendChannel } from '../../worker/channels/send';
import { getChannel, validateConfig } from '../../worker/channels/config';
import { runDelivery } from '../../worker/delivery';
import type { Channel, PushPayload } from '../../worker/types';
import { expectHttp, mockFetch } from './network';
import { request, saveChannel } from './helpers';

const config = {
  app_id: 'wx123',
  secret: 'app-secret',
  template_id: 'template-id',
  account_id: 'openid-default',
};
const channel: Channel = {
  name: '微信测试号',
  type: 'test',
  enabled: true,
  tokenHash: null,
  config,
};
const message: PushPayload = {
  title: '部署完成',
  description: '简要描述',
  content: '正文内容',
  url: 'https://example.com/result',
  to: '',
  render_mode: 'markdown',
};
const tokenUrl =
  'https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=wx123&secret=app-secret';
const sendUrl = (token = 'token-one') =>
  `https://api.weixin.qq.com/cgi-bin/message/template/send?access_token=${token}`;
const tokenResponse = (token = 'token-one') =>
  expectHttp(tokenUrl, 200, { access_token: token, expires_in: 7200 }, { method: 'GET' });
const sent = (token = 'token-one') => expectHttp(sendUrl(token), 200, { errcode: 0, msgid: 123 });

describe('WeChat test account', () => {
  it('validates all four fields and rejects missing or malformed configuration', () => {
    expect(validateConfig('test', config)).toEqual(config);
    for (const field of Object.keys(config))
      expect(() => validateConfig('test', { ...config, [field]: '' })).toThrow('微信测试号需要');
    expect(() => validateConfig('test', { ...config, account_id: 'one|two' })).toThrow();
  });
  it('stores credentials, edits without disclosing secrets, and sends original template fields with recipient override', async () => {
    await saveChannel(channel.name, 'test', config);
    const path = `/api/channel?name=${encodeURIComponent(channel.name)}`;
    const text = await (await request(path)).text();
    expect(text).not.toContain(config.secret);
    expect(JSON.parse(text)).toMatchObject({
      data: { has_secret: true, config: { app_id: 'wx123', template_id: 'template-id' } },
    });
    await request(
      path,
      { type: 'test', preserve_secrets: true, config: { ...config, secret: '' } },
      env.ADMIN_PASSWORD,
      'PUT',
    );
    const saved = await getChannel(env, channel.name);
    tokenResponse();
    expectHttp(
      sendUrl(),
      200,
      { errcode: 0, msgid: 123 },
      {
        requestBody: {
          touser: 'openid-override',
          template_id: 'template-id',
          url: message.url,
          client_msg_id: 'delivery-1',
          data: {
            title: { value: message.title },
            text: { value: message.description },
            description: { value: message.description },
            content: { value: message.content },
          },
        },
      },
    );
    await sendChannel(saved, { ...message, to: 'openid-override' }, env, 'delivery-1');
    const cached = await env.DB.prepare('SELECT * FROM provider_tokens').first<{
      cache_key: string;
      token_value: string;
      expires_at: number;
    }>();
    expect(cached!.token_value).toBe('token-one');
    expect(cached!.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
  it('shares a cached token across channels with the same credentials and refreshes on expiry', async () => {
    tokenResponse();
    sent();
    sent();
    await sendChannel(channel, message, env);
    await sendChannel(
      { ...channel, name: 'second', config: { ...config, account_id: 'another' } },
      message,
      env,
    );
    expect(mockFetch).toHaveBeenCalledTimes(3);
    await env.DB.prepare('UPDATE provider_tokens SET expires_at=0').run();
    tokenResponse('token-two');
    sent('token-two');
    await sendChannel(channel, message, env);
  });
  it('serializes concurrent token fetches across requests', async () => {
    tokenResponse();
    sent();
    sent();
    await Promise.all([sendChannel(channel, message, env), sendChannel(channel, message, env)]);
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
  it('refreshes one time after an explicit token expiry and keeps the provider deduplication ID', async () => {
    tokenResponse();
    expectHttp(sendUrl(), 200, { errcode: 42001, errmsg: 'secret-canary' });
    tokenResponse('fresh');
    sent('fresh');
    await sendChannel(channel, message, env, 'delivery-retry');
    const sends = mockFetch.mock.calls.filter(([url]) =>
      String(url).includes('/message/template/send'),
    );
    expect(sends).toHaveLength(2);
    for (const [, init] of sends)
      expect(JSON.parse(init!.body as string).client_msg_id).toBe('delivery-retry');
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });
  it('does not refresh indefinitely when replacement tokens are rejected', async () => {
    tokenResponse();
    expectHttp(sendUrl(), 200, { errcode: 40001 });
    tokenResponse('fresh');
    expectHttp(sendUrl('fresh'), 200, { errcode: 40014, errmsg: 'secret-canary' });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({
      retryable: false,
      message: expect.stringContaining('40014'),
    });
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });
  it('releases the token lease after credential errors and avoids leaking response secrets', async () => {
    expectHttp(
      tokenUrl,
      200,
      { errcode: 40125, errmsg: 'app-secret token-canary' },
      { method: 'GET' },
    );
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({
      retryable: false,
      message: '微信测试号错误 40125：AppSecret 无效',
    });
    const row = await env.DB.prepare('SELECT lease_until,lease_token FROM provider_tokens').first();
    expect(row).toMatchObject({ lease_until: 0, lease_token: null });
    tokenResponse();
    sent();
    await sendChannel(channel, message, env);
  });
  it('marks recipient/template errors permanent and busy/HTTP failures retryable', async () => {
    tokenResponse();
    expectHttp(sendUrl(), 200, { errcode: 40003, errmsg: 'token-canary' });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({
      retryable: false,
      message: expect.stringContaining('OpenID'),
    });
    expectHttp(sendUrl(), 200, { errcode: -1 });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({ retryable: true });
    expectHttp(sendUrl(), 429, 'token-canary', { headers: { 'Retry-After': '75' } });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({
      retryable: true,
      retryAfter: 75,
    });
    expectHttp(sendUrl(), 200, { errcode: 45009 });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({ retryable: false });
  });
  it('rejects malformed token and message responses, redirects, and invalid recipients', async () => {
    expectHttp(tokenUrl, 200, { access_token: 'bad', expires_in: 0 }, { method: 'GET' });
    await expect(sendChannel(channel, message, env)).rejects.toThrow('有效期');
    tokenResponse();
    expectHttp(sendUrl(), 200, { errcode: 0 });
    await expect(sendChannel(channel, message, env)).rejects.toThrow('模板消息结果');
    expectHttp(sendUrl(), 302, 'secret', { headers: { location: 'https://example.com' } });
    await expect(sendChannel(channel, message, env)).rejects.toMatchObject({
      retryable: false,
      message: '微信上游 HTTP 302',
    });
    await expect(sendChannel(channel, { ...message, to: 'one|two' }, env)).rejects.toThrow(
      'OpenID',
    );
  });
  it('uses new tokens after AppSecret changes and recovers an expired refresh lease', async () => {
    tokenResponse();
    sent();
    await sendChannel(channel, message, env);
    expectHttp(
      tokenUrl.replace('app-secret', 'new-secret'),
      200,
      { access_token: 'new-credential-token', expires_in: 7200 },
      { method: 'GET' },
    );
    sent('new-credential-token');
    await sendChannel({ ...channel, config: { ...config, secret: 'new-secret' } }, message, env);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM provider_tokens').first<{ n: number }>())!.n,
    ).toBe(2);
    await env.DB.prepare('UPDATE provider_tokens SET expires_at=0,lease_until=1,lease_token=?')
      .bind('abandoned')
      .run();
    tokenResponse('recovered');
    sent('recovered');
    await sendChannel(channel, message, env);
  });
  it('integrates with persisted delivery retries without re-fetching a valid token', async () => {
    await saveChannel(channel.name, 'test', config);
    tokenResponse();
    expectHttp(sendUrl(), 200, { errcode: -1 });
    const result = await (
      await request(
        '/push/admin',
        { channel: channel.name, description: 'retry', async: true },
        'test-push-token-00000000000000000000000000000',
      )
    ).json<{ uuid: string }>();
    const delivery = await env.DB.prepare('SELECT id FROM deliveries WHERE message_id=?')
      .bind(result.uuid)
      .first<{ id: string }>();
    expect(await runDelivery(env, delivery!.id)).toBe(60);
    await env.DB.prepare('UPDATE deliveries SET next_attempt_at=0').run();
    sent();
    expect(await runDelivery(env, delivery!.id)).toBeNull();
    expect(
      await env.DB.prepare('SELECT status FROM messages WHERE id=?').bind(result.uuid).first(),
    ).toMatchObject({ status: 2 });
  });
});
