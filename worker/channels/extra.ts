import { marked } from 'marked';
import { DeliveryError } from '../errors';
import { safeEndpoint } from '../security';
import type { Channel, PushPayload } from '../types';
import { providerRequest, byteLimit } from './http';
export function mailAddresses(raw: string): string[] {
  const list = raw.split(/[|;,]/).map((v) => v.trim());
  if (
    !list.length ||
    list.length > 10 ||
    list.some(
      (v) =>
        v.length > 254 ||
        !/^[-a-zA-Z0-9.!#$%&'*+/=?^_`{}~]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/.test(
          v,
        ),
    )
  )
    throw new DeliveryError('邮箱地址无效，最多 10 位收件人，用 | 分隔');
  return list;
}
export function oneBotTarget(raw: string) {
  const m = /^(?:(user|group)_)?([1-9]\d{0,15})$/.exec(raw);
  if (!m || !Number.isSafeInteger(Number(m[2])))
    throw new DeliveryError('OneBot 接收人需为 QQ 号、user_QQ号 或 group_群号');
  return m[1] === 'group'
    ? { message_type: 'group', group_id: Number(m[2]) }
    : { message_type: 'private', user_id: Number(m[2]) };
}
export async function sendOneBot(channel: Channel, message: PushPayload) {
  const url = safeEndpoint(channel.config.url!);
  url.pathname = url.pathname.replace(/\/$/, '') + '/send_msg';
  const text = message.content || message.description;
  byteLimit(text, 16384);
  const result = await providerRequest(
    url,
    {
      ...oneBotTarget(message.to || channel.config.account_id || ''),
      message: text,
      auto_escape: !channel.config.allow_cq,
    },
    channel.config.secret ? { Authorization: `Bearer ${channel.config.secret}` } : {},
  );
  if (result.status !== 'ok' || result.retcode !== 0)
    throw new DeliveryError(
      `OneBot 拒绝消息（${typeof result.retcode === 'number' ? result.retcode : '无结果码'}）；请检查机器人状态及接收人`,
    );
}
export async function sanitizeEmailHtml(html: string): Promise<string> {
  const allowed = new Set([
    'p',
    'br',
    'strong',
    'em',
    'del',
    'h1',
    'h2',
    'h3',
    'h4',
    'blockquote',
    'ul',
    'ol',
    'li',
    'pre',
    'code',
    'a',
    'table',
    'thead',
    'tbody',
    'tr',
    'th',
    'td',
    'hr',
  ]);
  const drop = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'template',
    'svg',
    'math',
    'textarea',
    'noscript',
  ]);
  const response = new HTMLRewriter()
    .on('*', {
      element(element) {
        const tag = element.tagName;
        if (!allowed.has(tag)) {
          if (drop.has(tag)) element.remove();
          else element.removeAndKeepContent();
          return;
        }
        for (const [name, value] of Array.from(element.attributes)) {
          if (!name) continue;
          if (tag === 'a' && name === 'href') {
            try {
              if (['https:', 'http:', 'mailto:'].includes(new URL(value || '').protocol)) continue;
            } catch {
              /* Invalid and relative URLs are removed. */
            }
          }
          if (tag === 'a' && name === 'title') continue;
          element.removeAttribute(name);
        }
      },
    })
    .onDocument({
      comments(comment) {
        comment.remove();
      },
    })
    .transform(new Response(html));
  // Input is bounded by the 16 KiB message limit; HTML is generated locally by marked.
  return response.text();
}
export async function sendEmail(channel: Channel, message: PushPayload, deliveryId?: string) {
  const text = [message.description, message.content].filter(Boolean).join('\n\n');
  const escape = (v: string) =>
    v.replace(
      /[&<>"']/g,
      (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
    );
  const html =
    message.render_mode === 'markdown'
      ? await sanitizeEmailHtml(await marked.parse(text, { async: false }))
      : `<pre>${escape(text)}</pre>`;
  const result = await providerRequest(
    'https://api.resend.com/emails',
    {
      from: channel.config.from,
      to: mailAddresses(message.to || channel.config.account_id || ''),
      subject: message.title || message.description.slice(0, 120) || '通知',
      text,
      html,
    },
    {
      Authorization: `Bearer ${channel.config.secret}`,
      ...(deliveryId ? { 'Idempotency-Key': deliveryId } : {}),
    },
  );
  if (typeof result.id !== 'string' || !result.id) throw new DeliveryError('邮件服务未返回邮件 ID');
}
const encoder = new TextEncoder();
const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (v) => v.toString(16).padStart(2, '0')).join('');
const sha = async (value: string) =>
  hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
async function hmac(key: Uint8Array, value: string) {
  return new Uint8Array(
    await crypto.subtle.sign(
      'HMAC',
      await crypto.subtle.importKey(
        'raw',
        new Uint8Array(key),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      ),
      encoder.encode(value),
    ),
  );
}
export async function tencentRequest(
  channel: Channel,
  message: PushPayload,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const host = 'monitor.tencentcloudapi.com',
    action = 'SendCustomAlarmMsg';
  const body = {
    Module: 'monitor',
    PolicyId: channel.config.account_id,
    Msg: message.description || message.content,
  };
  byteLimit(body.Msg, 1024);
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10),
    scope = `${date}/monitor/tc3_request`;
  const canonical = `POST\n/\n\ncontent-type:application/json\nhost:${host}\n\ncontent-type;host\n${await sha(JSON.stringify(body))}`;
  const toSign = `TC3-HMAC-SHA256\n${timestamp}\n${scope}\n${await sha(canonical)}`;
  const key = await hmac(
    await hmac(await hmac(encoder.encode('TC3' + channel.config.secret), date), 'monitor'),
    'tc3_request',
  );
  const signature = hex((await hmac(key, toSign)).buffer);
  return {
    url: `https://${host}/`,
    body,
    headers: {
      Authorization: `TC3-HMAC-SHA256 Credential=${channel.config.app_id}/${scope}, SignedHeaders=content-type;host, Signature=${signature}`,
      'X-TC-Action': action,
      'X-TC-Version': '2018-07-24',
      'X-TC-Timestamp': String(timestamp),
      'X-TC-Region': channel.config.other || 'ap-guangzhou',
    },
  };
}
export async function sendTencent(channel: Channel, message: PushPayload) {
  const req = await tencentRequest(channel, message),
    data = await providerRequest(req.url, req.body, req.headers);
  const result = data.Response as { Error?: { Code?: unknown }; RequestId?: unknown } | undefined;
  if (result?.Error) {
    const raw = result.Error.Code,
      code = typeof raw === 'string' && /^[a-zA-Z0-9.]{1,100}$/.test(raw) ? raw : 'Unknown';
    throw new DeliveryError(
      `腾讯云告警错误 ${code}：请检查策略、地域与 CAM 权限`,
      /^(InternalError|RequestLimitExceeded)(\.|$)/.test(code),
      60,
    );
  }
  if (typeof result?.RequestId !== 'string')
    throw new DeliveryError('腾讯云未返回有效的 RequestId');
}
