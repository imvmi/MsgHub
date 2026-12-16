import { DeliveryError } from '../errors';
import { readTextLimited } from '../input';
import { hmacBase64, safeEndpoint } from '../security';
import { sendWechatTest } from './wechat-test';
import { sendApp } from './apps';
import { sendEmail, sendOneBot, sendTencent } from './extra';
import { ownerId } from '../identity';
import type { AppEnv, Channel, PushPayload } from '../types';

type JsonObject = Record<string, unknown>;

function textFor(message: PushPayload): string {
  const text = message.content || message.description;
  return message.render_mode === 'code' ? `\`\`\`\n${text}\n\`\`\`` : text;
}

function checkLength(text: string, limit: number, bytes = false): void {
  const length = bytes ? new TextEncoder().encode(text).byteLength : text.length;
  if (length > limit)
    throw new DeliveryError(`消息超过该渠道的 ${limit} ${bytes ? '字节' : '字符'}限制；请缩短内容`);
}

function targets(value: string, numeric = false): string[] {
  if (!value || value === '@all') return [];
  const values = value.split('|');
  if (values.some((id) => !(numeric ? /^\d+$/ : /^[a-zA-Z0-9_@.-]+$/).test(id)))
    throw new DeliveryError('目标用户 ID 格式无效');
  return values;
}

function replaceTemplate(value: unknown, message: PushPayload, depth = 0): unknown {
  if (depth > 12) throw new DeliveryError('自定义模板嵌套过深');
  if (typeof value === 'string') {
    const values: Record<string, string> = {
      title: message.title,
      description: message.description,
      content: message.content,
      to: message.to,
      url: message.url,
    };
    return value.replace(
      /\{\{(title|description|content|to|url)\}\}|\$(title|description|content|to|url)\b/g,
      (_all, first: string | undefined, second: string | undefined) =>
        values[first ?? second ?? ''] ?? '',
    );
  }
  if (Array.isArray(value)) return value.map((item) => replaceTemplate(item, message, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replaceTemplate(item, message, depth + 1)]),
    );
  return value;
}

export async function buildRequest(
  channel: Channel,
  message: PushPayload,
): Promise<{ url: URL; body: unknown }> {
  const config = channel.config;
  let url = safeEndpoint(config.url || 'https://api.telegram.org');
  const text = textFor(message);
  const markdown = !!message.content && message.render_mode !== 'raw';
  let body: JsonObject;
  switch (channel.type) {
    case 'bark':
      url.pathname = `${url.pathname.replace(/\/$/, '')}/${encodeURIComponent(config.secret ?? '')}`;
      body = { title: message.title, body: text, ...(message.url ? { url: message.url } : {}) };
      break;
    case 'telegram': {
      checkLength(text, 4096);
      const chatId = message.to || config.account_id || '';
      if (!/^(?:-?\d+|@[a-zA-Z0-9_]+)$/.test(chatId))
        throw new DeliveryError('Telegram Chat ID 无效');
      url = new URL(`https://api.telegram.org/bot${config.secret}/sendMessage`);
      body = {
        chat_id: chatId,
        text,
        ...(markdown || message.render_mode === 'code' ? { parse_mode: 'Markdown' } : {}),
      };
      break;
    }
    case 'discord': {
      const users = targets(message.to, true);
      const prefix = message.to === '@all' ? '@everyone ' : users.map((id) => `<@${id}> `).join('');
      checkLength(prefix + text, 2000);
      url.searchParams.set('wait', 'true');
      body = {
        content: prefix + text,
        allowed_mentions: { parse: message.to === '@all' ? ['everyone'] : [], users },
      };
      break;
    }
    case 'corp':
      checkLength(text, markdown ? 4096 : 2048, true);
      body = markdown
        ? { msgtype: 'markdown', markdown: { content: text } }
        : {
            msgtype: 'text',
            text: {
              content: text,
              mentioned_list: message.to === '@all' ? ['@all'] : targets(message.to),
            },
          };
      break;
    case 'ding': {
      checkLength(text, 20000, true);
      if (config.secret) {
        const timestamp = Date.now().toString();
        url.searchParams.set('timestamp', timestamp);
        url.searchParams.set(
          'sign',
          await hmacBase64(config.secret, `${timestamp}\n${config.secret}`),
        );
      }
      body = {
        ...(markdown
          ? { msgtype: 'markdown', markdown: { title: message.title, text } }
          : { msgtype: 'text', text: { content: text } }),
        at: { isAtAll: message.to === '@all', atUserIds: targets(message.to) },
      };
      break;
    }
    case 'lark': {
      const prefix =
        message.to === '@all'
          ? '<at user_id="all">所有人</at>'
          : targets(message.to)
              .map((id) => `<at user_id="${id}"> </at>`)
              .join('');
      body = markdown
        ? {
            msg_type: 'interactive',
            card: {
              config: { wide_screen_mode: true },
              elements: [{ tag: 'div', text: { tag: 'lark_md', content: prefix + text } }],
            },
          }
        : { msg_type: 'text', content: { text: prefix + text } };
      if (config.secret) {
        const timestamp = Math.floor(Date.now() / 1000).toString();
        body.timestamp = timestamp;
        body.sign = await hmacBase64(`${timestamp}\n${config.secret}`, '');
      }
      break;
    }
    case 'custom':
      return { url, body: replaceTemplate(config.template, message) };
    default:
      throw new DeliveryError('该渠道不是 HTTP 投递渠道');
  }
  return { url, body };
}

export async function sendChannel(
  channel: Channel,
  message: PushPayload,
  env?: AppEnv,
  deliveryId?: string,
  messageId?: string,
): Promise<void> {
  if (channel.type === 'none') return;
  if (channel.type === 'email') return sendEmail(channel, message, deliveryId);
  if (channel.type === 'one_bot') return sendOneBot(channel, message);
  if (channel.type === 'tencent_alarm') return sendTencent(channel, message);
  if (channel.type === 'client') {
    if (!env) throw new DeliveryError('WebSocket 缺少运行环境');
    const sent = await env.CLIENTS.getByName(JSON.stringify([ownerId(env), channel.name])).publish(
      message,
      deliveryId || crypto.randomUUID(),
      messageId,
    );
    if (!sent) throw new DeliveryError('客户端未连接或连接已失效，请重新连接', true, 30);
    return;
  }
  if (channel.type === 'lark_app' || channel.type === 'corp_app') {
    if (!env) throw new DeliveryError('应用渠道缺少运行环境');
    return sendApp(env, channel, message, deliveryId);
  }
  if (channel.type === 'test') {
    if (!env) throw new DeliveryError('微信测试号缺少运行环境');
    return sendWechatTest(env, channel, message, deliveryId);
  }
  const { url, body } = await buildRequest(channel, message);
  let response: Response;
  let raw: string;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    // Check status first; never include credential-bearing URLs or provider bodies in errors/logs.
    if (!response.ok) {
      await response.body?.cancel();
      const seconds = Number(response.headers.get('Retry-After'));
      throw new DeliveryError(
        `上游 HTTP ${response.status}`,
        response.status === 429 || response.status >= 500,
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) : 30,
      );
    }
    if (channel.type === 'custom' || (channel.type === 'discord' && response.status === 204)) {
      await response.body?.cancel();
      return;
    }
    raw = await readTextLimited(response.body, 32768);
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    if (error instanceof Error && ['TimeoutError', 'AbortError', 'TypeError'].includes(error.name))
      throw new DeliveryError('上游连接失败或超时，投递结果可能不确定', true);
    throw new DeliveryError('上游响应读取失败');
  }
  let data: JsonObject;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
    data = parsed as JsonObject;
  } catch {
    throw new DeliveryError('上游返回了无效 JSON');
  }
  if (channel.type === 'telegram') {
    if (data.ok !== true) {
      const retry =
        data.error_code === 429 || (typeof data.error_code === 'number' && data.error_code >= 500);
      const parameters = data.parameters as { retry_after?: unknown } | undefined;
      const delay =
        typeof parameters?.retry_after === 'number'
          ? Math.min(3600, Math.max(1, parameters.retry_after))
          : 30;
      throw new DeliveryError(
        'Telegram API 拒绝消息，请检查消息格式、目标和 Bot 权限',
        retry,
        delay,
      );
    }
  } else if (channel.type === 'discord') {
    if (typeof data.id !== 'string') throw new DeliveryError('Discord 未返回消息 ID');
  } else {
    const code = channel.type === 'corp' || channel.type === 'ding' ? data.errcode : data.code;
    if (code !== (channel.type === 'bark' ? 200 : 0))
      throw new DeliveryError(`${channel.type} API 拒绝消息，请检查渠道配置和消息格式`);
  }
}
