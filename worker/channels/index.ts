import { ApiError, DeliveryError } from '../errors';
import { field, record } from '../input';
import {
  channelTypes,
  type AppEnv,
  type Channel,
  type ChannelConfig,
  type ChannelType,
  type PushPayload,
} from '../types';
import type { ChannelPlugin, WebhookPlugin } from './plugin';
import { bark } from './plugins/bark';
import { client } from './plugins/client';
import { corp } from './plugins/corp';
import { corpApp } from './plugins/corp-app';
import { custom } from './plugins/custom';
import { ding } from './plugins/ding';
import { discord } from './plugins/discord';
import { email } from './plugins/email';
import { group } from './plugins/group';
import { lark } from './plugins/lark';
import { larkApp } from './plugins/lark-app';
import { none } from './plugins/none';
import { oneBot } from './plugins/one-bot';
import { telegram } from './plugins/telegram';
import { tencentAlarm } from './plugins/tencent-alarm';
import { wechatTest } from './plugins/wechat-test';

/** Every channel type and its plugin. To add a type, add it to shared/api.ts and register it here. */
const plugins: Record<ChannelType, ChannelPlugin> = {
  none,
  bark,
  discord,
  telegram,
  corp,
  ding,
  lark,
  custom,
  group,
  test: wechatTest,
  email,
  lark_app: larkApp,
  corp_app: corpApp,
  one_bot: oneBot,
  tencent_alarm: tencentAlarm,
  client,
};

export function validateConfig(type: string, value: unknown): ChannelConfig {
  if (!channelTypes.includes(type as ChannelType)) throw new ApiError('该渠道类型尚未实现');
  const input = record(value);
  const base: ChannelConfig = {};
  for (const key of ['url', 'secret', 'account_id'] as const) {
    const item = field(input, key, 2048);
    if (item) base[key] = item;
  }
  try {
    return plugins[type as ChannelType].validate(input, base);
  } catch (error) {
    if (error instanceof ApiError || !(error instanceof Error)) throw error;
    throw new ApiError(error.message || '渠道配置无效');
  }
}

export function sendChannel(
  channel: Channel,
  message: PushPayload,
  env?: AppEnv,
  deliveryId?: string,
  messageId?: string,
): Promise<void> {
  return plugins[channel.type].send(channel, message, { env, deliveryId, messageId });
}

/** The HTTP request a webhook channel would send; used by tests. */
export function buildRequest(channel: Channel, message: PushPayload) {
  const plugin = plugins[channel.type] as Partial<WebhookPlugin>;
  if (!plugin.request) throw new DeliveryError('该渠道不是 HTTP 投递渠道');
  return plugin.request(channel, message);
}
