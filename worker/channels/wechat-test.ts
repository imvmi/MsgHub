import { DeliveryError } from '../errors';
import { readTextLimited } from '../input';
import { hashToken } from '../security';
import type { AppEnv, Channel, PushPayload } from '../types';

type Json = Record<string, unknown>;
interface CachedToken {
  token_value: string | null;
  expires_at: number;
}
interface Token {
  value: string;
  stored: string;
  key: string;
}
const now = () => Math.floor(Date.now() / 1000);
const invalidTokens = new Set([40001, 40014, 42001]);

function apiError(code: number): DeliveryError {
  const reasons: Record<number, string> = {
    [-1]: '微信服务繁忙，请稍后重试',
    40001: 'AppSecret 错误或 access token 无效',
    40003: 'OpenID 无效，请确认接收人已关注当前测试号',
    40013: 'AppID 无效',
    40014: 'access token 无效',
    40036: '模板 ID 长度无效',
    40037: '模板 ID 无效，请使用当前测试号的模板',
    40125: 'AppSecret 无效',
    40164: '调用 IP 不在微信白名单中，请检查账号设置',
    40243: 'AppSecret 已被冻结',
    42001: 'access token 已过期',
    43004: '接收人尚未关注当前测试号',
    45009: '微信接口调用额度已用完',
    45011: '调用过于频繁，请稍后重试',
    47003: '模板字段或内容不符合微信要求',
  };
  return new DeliveryError(
    `微信测试号错误 ${code}：${reasons[code] || '请求被拒绝，请检查测试号、接收人和模板配置'}`,
    code === -1 || code === 45011,
    60,
  );
}

async function wechatRequest(url: URL, body?: unknown): Promise<Json> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      const delay = Number(response.headers.get('Retry-After'));
      throw new DeliveryError(
        `微信上游 HTTP ${response.status}`,
        response.status === 429 || response.status >= 500,
        Number.isFinite(delay) && delay > 0 ? Math.min(delay, 3600) : 30,
      );
    }
    const raw = await readTextLimited(response.body, 32768);
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new DeliveryError('微信返回了无效 JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new DeliveryError('微信返回了无效响应');
    return data as Json;
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    if (
      error instanceof Error &&
      ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name)
    ) {
      throw new DeliveryError('微信连接失败或超时，投递结果可能不确定', true);
    }
    // Never return upstream bodies or URLs: they can contain the AppSecret/access_token.
    throw new DeliveryError('微信响应读取失败');
  }
}

async function accessToken(env: AppEnv, channel: Channel): Promise<Token> {
  const key = await hashToken(
    JSON.stringify(['wechat-test', channel.config.app_id, channel.config.secret]),
  );
  const deadline = Date.now() + 5000;
  do {
    const row = await env.DB.prepare(
      'SELECT token_value,expires_at FROM provider_tokens WHERE cache_key=?',
    )
      .bind(key)
      .first<CachedToken>();
    if (row?.token_value && row.expires_at > now()) {
      return { value: row.token_value, stored: row.token_value, key };
    }
    const lease = crypto.randomUUID();
    const claimed = await env.DB.prepare(
      `INSERT INTO provider_tokens(cache_key,lease_until,lease_token) VALUES(?,?,?)
      ON CONFLICT(cache_key) DO UPDATE SET lease_until=excluded.lease_until,lease_token=excluded.lease_token
      WHERE provider_tokens.lease_until<=? AND provider_tokens.expires_at<=? RETURNING cache_key`,
    )
      .bind(key, now() + 30, lease, now(), now())
      .first();
    if (claimed) {
      try {
        const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
        url.searchParams.set('grant_type', 'client_credential');
        url.searchParams.set('appid', channel.config.app_id!);
        url.searchParams.set('secret', channel.config.secret!);
        const data = await wechatRequest(url);
        if (typeof data.errcode === 'number' && data.errcode !== 0) throw apiError(data.errcode);
        if (
          typeof data.access_token !== 'string' ||
          !data.access_token ||
          data.access_token.length > 4096 ||
          typeof data.expires_in !== 'number' ||
          !Number.isFinite(data.expires_in) ||
          data.expires_in <= 0
        ) {
          throw new DeliveryError('微信未返回有效的 access token 或有效期');
        }
        const stored = data.access_token;
        const ttl = Math.floor(Math.min(data.expires_in, 7200));
        const result = await env.DB.prepare(
          `UPDATE provider_tokens SET token_value=?,expires_at=?,lease_until=0,lease_token=NULL
          WHERE cache_key=? AND lease_token=?`,
        )
          .bind(stored, now() + Math.max(1, ttl - Math.min(120, Math.floor(ttl / 10))), key, lease)
          .run();
        if (!result.meta.changes) throw new DeliveryError('微信令牌刷新租约已过期，请重试', true);
        return { value: data.access_token, stored, key };
      } finally {
        await env.DB.prepare(
          'UPDATE provider_tokens SET lease_until=0,lease_token=NULL WHERE cache_key=? AND lease_token=?',
        )
          .bind(key, lease)
          .run();
      }
    }
    // Bound contention waits so a delivery stays within its 60-second lease.
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new DeliveryError('微信令牌正在刷新，请稍后重试', true, 5);
}

export async function sendWechatTest(
  env: AppEnv,
  channel: Channel,
  message: PushPayload,
  deliveryId?: string,
): Promise<void> {
  const to = message.to || channel.config.account_id || '';
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(to))
    throw new DeliveryError('微信测试号需要有效的接收人 OpenID');
  const body = {
    touser: to,
    template_id: channel.config.template_id,
    url: message.url,
    ...(deliveryId ? { client_msg_id: deliveryId } : {}),
    data: {
      title: { value: message.title },
      text: { value: message.description },
      description: { value: message.description },
      content: { value: message.content },
    },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await accessToken(env, channel);
    const url = new URL('https://api.weixin.qq.com/cgi-bin/message/template/send');
    url.searchParams.set('access_token', token.value);
    const data = await wechatRequest(url, body);
    if (data.errcode === 0 && (typeof data.msgid === 'number' || typeof data.msgid === 'string'))
      return;
    if (typeof data.errcode !== 'number' || data.errcode === 0)
      throw new DeliveryError('微信未返回有效的模板消息结果');
    if (invalidTokens.has(data.errcode)) {
      // An old request must not invalidate a newer token refreshed by another consumer.
      await env.DB.prepare(
        'UPDATE provider_tokens SET expires_at=0 WHERE cache_key=? AND token_value=?',
      )
        .bind(token.key, token.stored)
        .run();
      if (attempt === 0) continue;
    }
    throw apiError(data.errcode);
  }
}
