import { env } from 'cloudflare:workers';
import { describe, it, expect } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { sendChannel, validateConfig } from '../../worker/channels';
import { sanitizeEmailHtml } from '../../worker/channels/plugins/email';
import { tencentRequest } from '../../worker/channels/plugins/tencent-alarm';
import { mockFetch } from './network';
import { saveChannel, request } from './helpers';
import type { Channel, PushPayload } from '../../worker/types';
const message: PushPayload = {
  title: '部署提醒',
  description: '描述',
  content: '**正文**',
  url: 'https://example.com/message',
  to: '',
  render_mode: 'markdown',
};
const config = {
  email: { secret: 'resend-secret', from: 'notify@example.com', account_id: 'a@example.com' },
  lark_app: { app_id: 'cli_app', secret: 'app-secret', account_id: 'open_id:ou_a' },
  corp_app: { app_id: 'wwCorp|1000002', secret: 'corp-secret', account_id: 'user1|user2' },
  one_bot: { url: 'https://bot.example.com', secret: 'bot-secret', account_id: 'group_12345' },
  tencent_alarm: {
    app_id: 'AKIDexample',
    secret: 'tencent-secret',
    account_id: 'policy-test',
    other: 'ap-guangzhou',
  },
  client: { secret: 'client-secret-000000000000000000000000' },
};
function channel(type: keyof typeof config): Channel {
  return {
    name: type,
    type,
    config: validateConfig(type, config[type]),
    enabled: true,
    tokenHash: null,
  };
}
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
async function captured(index: number) {
  const [input, init] = mockFetch.mock.calls[index]!;
  const req = new Request(input, init);
  return { req, body: req.method === 'POST' ? await req.json<Record<string, unknown>>() : null };
}

describe('remaining upstream channel adapters', () => {
  it('removes conditional HTML comments, active elements and all unsafe attributes from email', async () => {
    const html = await sanitizeEmailHtml(
      '<p onclick="bad()" style="color:red" id="x">safe</p><!--[if mso]><img src="https://tracking.example"><![endif]--><svg><a href="javascript:bad()">bad</a></svg><a href="javascript:bad()" onclick="bad()">link</a><a href="https://example.com" title="safe">good</a>',
    );
    expect(html).toBe('<p>safe</p><a>link</a><a href="https://example.com" title="safe">good</a>');
  });
  it('validates all six channel types and preserves/redacts credentials when edited', async () => {
    for (const type of Object.keys(config) as (keyof typeof config)[]) {
      await saveChannel(type, type, config[type]);
      const get = await request(`/api/channel?name=${type}`);
      const data = (
        await get.json<{ data: { config: Record<string, unknown>; has_secret: boolean } }>()
      ).data;
      expect(data.has_secret).toBe(true);
      expect(JSON.stringify(data)).not.toContain(config[type].secret);
      expect(
        (
          await request(
            `/api/channel?name=${type}`,
            { type, config: { ...data.config, secret: '' }, preserve_secrets: true },
            env.ADMIN_PASSWORD,
            'PUT',
          )
        ).status,
      ).toBe(200);
    }
    for (const [type, bad] of [
      ['client', { secret: 'short' }],
      ['email', { ...config.email, from: 'bad\r\nBcc:evil' }],
      ['lark_app', { ...config.lark_app, account_id: 'wrong' }],
      ['corp_app', { ...config.corp_app, app_id: 'wwCorp' }],
      ['one_bot', { ...config.one_bot, url: 'http://127.0.0.1' }],
      ['tencent_alarm', { ...config.tencent_alarm, other: 'gz' }],
    ] as const)
      expect(() => validateConfig(type, bad)).toThrow();
  });
  it('sends sanitized Markdown email with recipient override and stable provider idempotency', async () => {
    mockFetch.mockResolvedValueOnce(response({ id: 'email-id' }));
    await sendChannel(
      channel('email'),
      {
        ...message,
        content:
          '**正文** <script>alert(1)</script> ![track](https://evil.example/image) [bad](javascript:alert(1))',
        to: 'b@example.com|c@example.com',
      },
      env,
      'delivery-1',
    );
    const { req, body } = await captured(0);
    expect(req.url).toBe('https://api.resend.com/emails');
    expect(req.headers.get('Authorization')).toBe('Bearer resend-secret');
    expect(req.headers.get('Idempotency-Key')).toBe('delivery-1');
    expect(body?.to).toEqual(['b@example.com', 'c@example.com']);
    expect(body?.html).toContain('<strong>正文</strong>');
    expect(body?.html).not.toMatch(/script|<img|javascript:/);
    expect(body?.text).toContain('正文');
  });
  it('retries rate-limited email and rejects invalid recipients before network access', async () => {
    mockFetch.mockResolvedValueOnce(
      new Response('', { status: 429, headers: { 'Retry-After': '20' } }),
    );
    await expect(sendChannel(channel('email'), message, env)).rejects.toMatchObject({
      retryable: true,
      retryAfter: 20,
    });
    await expect(sendChannel(channel('email'), { ...message, to: 'bad' }, env)).rejects.toThrow(
      '邮箱',
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
  it('routes OneBot private/group messages and makes CQ interpretation explicit', async () => {
    mockFetch.mockImplementation(async () =>
      response({ status: 'ok', retcode: 0, data: { message_id: 1 } }),
    );
    await sendChannel(channel('one_bot'), message, env);
    const first = await captured(0);
    expect(first.req.url).toBe('https://bot.example.com/send_msg');
    expect(first.req.headers.get('Authorization')).toBe('Bearer bot-secret');
    expect(first.body).toMatchObject({ message_type: 'group', group_id: 12345, auto_escape: true });
    const c = channel('one_bot');
    c.config.allow_cq = true;
    await sendChannel(c, { ...message, to: 'user_123' }, env);
    expect((await captured(1)).body).toMatchObject({
      message_type: 'private',
      user_id: 123,
      auto_escape: false,
    });
    await expect(sendChannel(c, { ...message, to: 'group_bad' }, env)).rejects.toThrow(
      'OneBot 接收人',
    );
  });
  it('does not mistake a OneBot async acknowledgement or error for completed delivery', async () => {
    mockFetch.mockResolvedValue(response({ status: 'async', retcode: 1 }));
    await expect(sendChannel(channel('one_bot'), message, env)).rejects.toMatchObject({
      retryable: false,
    });
  });
  it('caches plaintext Feishu tokens and serializes app message content', async () => {
    mockFetch
      .mockResolvedValueOnce(
        response({ code: 0, tenant_access_token: 'tenant-secret', expire: 7200 }),
      )
      .mockImplementation(async () => response({ code: 0, data: { message_id: 'om_a' } }));
    await sendChannel(channel('lark_app'), message, env, 'delivery-2');
    await sendChannel(
      channel('lark_app'),
      { ...message, to: 'chat_id:oc_group' },
      env,
      'delivery-3',
    );
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect((await captured(0)).body).toEqual({ app_id: 'cli_app', app_secret: 'app-secret' });
    const sent = await captured(1);
    expect(sent.req.headers.get('Authorization')).toBe('Bearer tenant-secret');
    expect(sent.req.url).toContain('receive_id_type=open_id');
    expect(sent.body?.uuid).toBe('delivery-2');
    expect(JSON.parse(String(sent.body?.content)).elements[0].text.content).toBe('**正文**');
    const rows = await env.DB.prepare('SELECT token_value FROM provider_tokens').all();
    expect(JSON.stringify(rows)).toContain('tenant-secret');
  });
  it('refreshes an explicitly expired Feishu token once including HTTP 401 responses', async () => {
    mockFetch
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: 'old', expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 99991663 }, 401))
      .mockResolvedValueOnce(response({ code: 0, tenant_access_token: 'new', expire: 7200 }))
      .mockResolvedValueOnce(response({ code: 0 }));
    await sendChannel(channel('lark_app'), message, env);
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect((await captured(3)).req.headers.get('Authorization')).toBe('Bearer new');
  });
  it('shares one token refresh under concurrent application sends', async () => {
    let tokenCalls = 0;
    mockFetch.mockImplementation(async (input) => {
      if (String(input).includes('/tenant_access_token/')) {
        tokenCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return response({ code: 0, tenant_access_token: 'shared', expire: 7200 });
      }
      return response({ code: 0 });
    });
    await Promise.all([
      sendChannel(channel('lark_app'), message, env),
      sendChannel(channel('lark_app'), message, env),
    ]);
    expect(tokenCalls).toBe(1);
  });
  it('sends enterprise WeChat Markdown and reports partial recipient failure without retry', async () => {
    mockFetch
      .mockResolvedValueOnce(response({ errcode: 0, access_token: 'corp-token', expires_in: 7200 }))
      .mockResolvedValueOnce(response({ errcode: 0 }))
      .mockResolvedValueOnce(response({ errcode: 0, invaliduser: 'user2' }));
    await sendChannel(channel('corp_app'), message, env);
    const sent = await captured(1);
    expect(sent.body).toMatchObject({
      agentid: 1000002,
      touser: 'user1|user2',
      msgtype: 'markdown',
      markdown: { content: '**正文**' },
    });
    expect(sent.req.url).toContain('access_token=corp-token');
    await expect(sendChannel(channel('corp_app'), message, env)).rejects.toMatchObject({
      retryable: false,
    });
  });
  it('supports fixed-egress enterprise proxy and validates plugin cards before sending', async () => {
    const c = channel('corp_app');
    c.config.url = 'https://proxy.example.com/wechat';
    c.config.other = 'plugin';
    await expect(sendChannel(c, { ...message, url: '' }, env)).rejects.toThrow('需要消息 URL');
    expect(mockFetch).not.toHaveBeenCalled();
    mockFetch
      .mockResolvedValueOnce(response({ errcode: 0, access_token: 'corp-token', expires_in: 7200 }))
      .mockResolvedValueOnce(response({ errcode: 0 }));
    await sendChannel(c, message, env);
    expect((await captured(0)).req.url).toContain(
      'https://proxy.example.com/wechat/cgi-bin/gettoken',
    );
    expect((await captured(1)).body).toMatchObject({
      msgtype: 'textcard',
      textcard: { url: message.url },
    });
  });
  it('signs Tencent API 3.0 exactly and recognizes provider errors', async () => {
    const c = channel('tencent_alarm'),
      timestamp = 1700000000;
    const req = await tencentRequest(c, message, timestamp);
    const sha = (s: string) => createHash('sha256').update(s).digest('hex'),
      hmac = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s).digest();
    const date = '2023-11-14',
      scope = date + '/monitor/tc3_request';
    const canonical =
      'POST\n/\n\ncontent-type:application/json\nhost:monitor.tencentcloudapi.com\n\ncontent-type;host\n' +
      sha(JSON.stringify(req.body));
    const key = hmac(hmac(hmac('TC3tencent-secret', date), 'monitor'), 'tc3_request');
    const signature = hmac(
      key,
      `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${sha(canonical)}`,
    ).toString('hex');
    expect(req.headers.Authorization).toContain(`Signature=${signature}`);
    expect(req.body).toEqual({ Module: 'monitor', PolicyId: 'policy-test', Msg: '描述' });
    mockFetch
      .mockResolvedValueOnce(response({ Response: { RequestId: 'req-id' } }))
      .mockResolvedValueOnce(
        response({
          Response: { Error: { Code: 'AuthFailure.SecretIdNotFound', Message: 'sensitive' } },
        }),
      );
    await sendChannel(c, message, env);
    await expect(sendChannel(c, message, env)).rejects.toThrow('AuthFailure.SecretIdNotFound');
  });
});
