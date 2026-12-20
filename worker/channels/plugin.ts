import { ApiError, DeliveryError } from '../errors';
import { safeEndpoint } from '../security';
import type { AppEnv, Channel, ChannelConfig, PushPayload } from '../types';
import { requestJson, type Json } from './http';

interface SendContext {
  env?: AppEnv;
  deliveryId?: string;
  messageId?: string;
}

/** One channel type: how its console config is checked and how a message is delivered. */
export interface ChannelPlugin {
  /**
   * Turns console input into the stored config. `base` already holds the url, secret and
   * account_id strings. Throw ApiError (or Error) with a message for the user.
   */
  validate(input: Record<string, unknown>, base: ChannelConfig): ChannelConfig;
  send(channel: Channel, message: PushPayload, context: SendContext): Promise<void>;
}

/** A channel that posts one JSON body to a webhook URL. */
export interface WebhookPlugin extends ChannelPlugin {
  request(channel: Channel, message: PushPayload): Promise<WebhookRequest>;
}

export interface WebhookRequest {
  url: URL;
  /** `undefined` sends no body. With `raw`, a string sent as-is; otherwise JSON-encoded. */
  body: unknown;
  method?: string;
  headers?: Record<string, string>;
  raw?: boolean;
}

export function requireEnv(context: SendContext, label: string): AppEnv {
  if (!context.env) throw new DeliveryError(`${label}缺少运行环境`);
  return context.env;
}

export function webhookPlugin(spec: {
  validate: ChannelPlugin['validate'];
  request: WebhookPlugin['request'];
  /** Checks the provider's reply (`null` for 204). Omit to ignore the reply body. */
  verify?: (data: Json | null) => void;
}): WebhookPlugin {
  return {
    validate: spec.validate,
    request: spec.request,
    async send(channel, message) {
      const { url, body, method, headers, raw } = await spec.request(channel, message);
      const data = await requestJson(url, body, {
        method,
        headers,
        rawBody: raw,
        ignoreBody: !spec.verify,
      });
      spec.verify?.(data);
    },
  };
}

/** Requires a safe webhook URL; `check` adds provider-specific rules. */
export function webhookUrl(
  base: ChannelConfig,
  check?: (url: URL) => boolean,
  message = '该渠道需要 url',
): ChannelConfig {
  if (!base.url) throw new ApiError('该渠道需要 url');
  const url = safeEndpoint(base.url);
  if (check && !check(url)) throw new ApiError(message);
  return base;
}

export function rejected(type: string) {
  return new DeliveryError(`${type} API 拒绝消息，请检查渠道配置和消息格式`);
}

/** The message body for chat channels: content if present, else description. */
export function textFor(message: PushPayload): string {
  const text = message.content || message.description;
  return message.render_mode === 'code' ? `\`\`\`\n${text}\n\`\`\`` : text;
}

/** Whether the text should be rendered as Markdown by the provider. */
export const isMarkdown = (message: PushPayload) =>
  !!message.content && message.render_mode !== 'raw';

export function checkLength(text: string, limit: number, bytes = false): void {
  const length = bytes ? new TextEncoder().encode(text).byteLength : text.length;
  if (length > limit)
    throw new DeliveryError(`消息超过该渠道的 ${limit} ${bytes ? '字节' : '字符'}限制；请缩短内容`);
}

/** Splits `a|b|c` mention targets; `@all` and empty mean no individual mentions. */
export function mentionTargets(value: string, numeric = false): string[] {
  if (!value || value === '@all') return [];
  const values = value.split('|');
  if (values.some((id) => !(numeric ? /^\d+$/ : /^[a-zA-Z0-9_@.-]+$/).test(id)))
    throw new DeliveryError('目标用户 ID 格式无效');
  return values;
}
