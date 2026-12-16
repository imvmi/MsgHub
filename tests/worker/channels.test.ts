import { createHmac } from 'node:crypto';
import { expectHttp } from './network';
import { describe, expect, it, vi } from 'vitest';
import { buildRequest, sendChannel } from '../../worker/channels/send';
import { validateConfig } from '../../worker/channels/config';
import type { Channel, ChannelConfig, ChannelType, PushPayload } from '../../worker/types';

const payload: PushPayload = {
  title: '状态',
  description: 'hello',
  content: '',
  url: '',
  to: '',
  render_mode: 'markdown',
};
const channel = (type: ChannelType, config: ChannelConfig): Channel => ({
  name: 'test',
  type,
  config,
  enabled: true,
  tokenHash: null,
});

describe('HTTP channel protocols', () => {
  it('sends Bark JSON with encoded device key and detects a business failure', async () => {
    const c = channel('bark', { url: 'https://api.day.app', secret: 'device/key' });
    expectHttp(
      'https://api.day.app/device%2Fkey',
      200,
      { code: 200 },
      { requestBody: { title: '状态', body: 'hello' } },
    );
    await sendChannel(c, payload);
    expectHttp('https://api.day.app/device%2Fkey', 200, { code: 400, message: 'secret-canary' });
    await expect(sendChannel(c, payload)).rejects.toThrow('bark API 拒绝消息');
  });

  it('waits for Discord acknowledgement and suppresses implicit mentions', async () => {
    const c = channel('discord', { url: 'https://discord.com/api/webhooks/123/token' });
    const body = { content: '<@42> hello', allowed_mentions: { parse: [], users: ['42'] } };
    expectHttp(
      'https://discord.com/api/webhooks/123/token?wait=true',
      200,
      { id: '456' },
      { requestBody: body },
    );
    await sendChannel(c, { ...payload, to: '42' });
    await expect(buildRequest(c, { ...payload, content: 'x'.repeat(2001) })).rejects.toThrow(
      '2000',
    );
  });

  it('places enterprise WeChat mentions inside the text object and supports Markdown', async () => {
    const c = channel('corp', { url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=key' });
    const { body } = await buildRequest(c, { ...payload, to: '@all' });
    expect(body).toEqual({ msgtype: 'text', text: { content: 'hello', mentioned_list: ['@all'] } });
    expectHttp('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=key', 200, { errcode: 0 });
    await sendChannel(c, { ...payload, content: '**Markdown**' });
  });

  it('handles Telegram raw/Markdown and provider 429 Retry-After', async () => {
    const c = channel('telegram', { secret: '123:token', account_id: '-100123' });
    const { body } = await buildRequest(c, { ...payload, content: '*raw*', render_mode: 'raw' });
    expect(body).toEqual({ chat_id: '-100123', text: '*raw*' });
    expectHttp('https://api.telegram.org/bot123:token/sendMessage', 200, { ok: true });
    await sendChannel(c, { ...payload, content: '*bold*' });
    expectHttp('https://api.telegram.org/bot123:token/sendMessage', 200, {
      ok: false,
      error_code: 429,
      parameters: { retry_after: 90 },
    });
    await expect(sendChannel(c, payload)).rejects.toMatchObject({
      retryable: true,
      retryAfter: 90,
    });
    await expect(buildRequest(c, { ...payload, content: 'x'.repeat(4097) })).rejects.toThrow(
      '4096',
    );
  });

  it('uses DingTalk millisecond timestamps and the documented HMAC input', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1800000000123);
    const c = channel('ding', {
      url: 'https://oapi.dingtalk.com/robot/send?access_token=token',
      secret: 'SECsecret',
    });
    const { url, body } = await buildRequest(c, { ...payload, to: '@all' });
    expect(url.searchParams.get('timestamp')).toBe('1800000000123');
    expect(url.searchParams.get('sign')).toBe(
      createHmac('sha256', 'SECsecret').update('1800000000123\nSECsecret').digest('base64'),
    );
    expect(body).toMatchObject({ at: { isAtAll: true, atUserIds: [] } });
    expectHttp(url, 200, { errcode: 0 });
    await sendChannel(c, { ...payload, to: '@all' });
    const noSign = await buildRequest(channel('ding', { ...c.config, secret: undefined }), payload);
    expect(noSign.url.searchParams.has('sign')).toBe(false);
  });

  it('uses Feishu seconds and signs an empty message with timestamp + secret as the HMAC key', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1800000000123);
    const c = channel('lark', {
      url: 'https://open.feishu.cn/open-apis/bot/v2/hook/token',
      secret: 'secret',
    });
    const { body } = await buildRequest(c, { ...payload, content: '**bold**', to: '@all' });
    expect(body).toMatchObject({
      msg_type: 'interactive',
      timestamp: '1800000000',
      sign: createHmac('sha256', '1800000000\nsecret').update('').digest('base64'),
    });
    expectHttp('https://open.feishu.cn/open-apis/bot/v2/hook/token', 200, { code: 0 });
    await sendChannel(c, payload);
  });

  it('substitutes custom JSON values safely without string injection or secondary expansion', async () => {
    const c = channel('custom', {
      url: 'https://hooks.example.com/notify',
      template: { text: '$content', nested: ['{{title}}', 42] },
    });
    const tricky = '"},"admin":true,"x":"$title';
    const { body } = await buildRequest(c, { ...payload, content: tricky });
    expect(body).toEqual({ text: tricky, nested: ['状态', 42] });
    expectHttp('https://hooks.example.com/notify', 202, 'accepted', { requestBody: body });
    await sendChannel(c, { ...payload, content: tricky });
  });

  it('does not follow redirects or expose upstream secrets in error messages', async () => {
    const c = channel('custom', {
      url: 'https://hooks.example.com/notify',
      template: { text: '$description' },
    });
    expectHttp('https://hooks.example.com/notify', 302, 'secret-canary', {
      headers: { location: 'https://other.example.com' },
    });
    await expect(sendChannel(c, payload)).rejects.toMatchObject({
      message: '上游 HTTP 302',
      retryable: false,
    });
    expectHttp('https://hooks.example.com/notify', 429, 'secret-canary', {
      headers: { 'Retry-After': '60' },
    });
    await expect(sendChannel(c, payload)).rejects.toMatchObject({
      message: '上游 HTTP 429',
      retryable: true,
      retryAfter: 60,
    });
  });

  it('validates official bot endpoints', () => {
    expect(() => validateConfig('corp', { url: 'https://example.com' })).toThrow();
    expect(() => validateConfig('telegram', { secret: 'bad', account_id: '123' })).toThrow();
    expect(validateConfig('bark', { secret: 'device' })).toMatchObject({
      url: 'https://api.day.app',
    });
  });
});
