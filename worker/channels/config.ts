import { ownerId } from '../identity';
import { ApiError } from '../errors';
import { field, record } from '../input';
import { safeEndpoint, hashToken } from '../security';
import { larkTarget, corpTarget } from './apps';
import { mailAddresses, oneBotTarget } from './extra';
import {
  channelTypes,
  type AppEnv,
  type Channel,
  type ChannelConfig,
  type ChannelRow,
  type ChannelType,
} from '../types';
import type { ChannelDetail } from '../../shared/api';

export function channelName(value: string): string {
  if (!value || Array.from(value).length > 64) throw new ApiError('渠道名称需为 1–64 个字符');
  return value;
}

export function validateConfig(type: string, value: unknown): ChannelConfig {
  if (!channelTypes.includes(type as ChannelType)) throw new ApiError('该渠道类型尚未实现');
  const input = record(value);
  const config: ChannelConfig = {};
  for (const key of ['url', 'secret', 'account_id'] as const) {
    const item = field(input, key, 2048);
    if (item) config[key] = item;
  }
  if (type === 'none') return {};
  if (['email', 'lark_app', 'corp_app', 'one_bot', 'tencent_alarm', 'client'].includes(type)) {
    config.app_id = field(input, 'app_id', 256);
    config.other = field(input, 'other', 128);
    try {
      if (type === 'client') {
        if (!config.secret || config.secret.length < 32)
          throw new Error('WebSocket 连接密钥至少 32 字符');
        return { secret: config.secret };
      }
      if (type === 'email') {
        const from = field(input, 'from', 254);
        if (!config.secret || mailAddresses(from).length !== 1)
          throw new Error('邮件需要 Resend API Key 和单个发件邮箱');
        mailAddresses(config.account_id || '');
        return { from, secret: config.secret, account_id: config.account_id };
      }
      if (type === 'one_bot') {
        const url = safeEndpoint(config.url || '');
        if (url.search) throw new Error('OneBot 服务器地址不能含查询参数');
        oneBotTarget(config.account_id || '');
        if (input.allow_cq !== undefined && typeof input.allow_cq !== 'boolean')
          throw new Error('allow_cq 必须为布尔值');
        return {
          url: url.toString(),
          secret: config.secret,
          account_id: config.account_id,
          allow_cq: input.allow_cq === true,
        };
      }
      if (!config.app_id || !config.secret) throw new Error('应用 ID 和密钥不能为空');
      if (type === 'lark_app') {
        larkTarget(config.account_id || '');
        const url = safeEndpoint(config.url || 'https://open.feishu.cn');
        if (
          !['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname) ||
          url.pathname !== '/' ||
          url.search
        )
          throw new Error(
            '飞书应用服务器仅支持 https://open.feishu.cn 或 https://open.larksuite.com',
          );
        return {
          app_id: config.app_id,
          secret: config.secret,
          account_id: config.account_id,
          url: url.origin,
        };
      }
      if (type === 'corp_app') {
        if (!/^[a-zA-Z0-9_-]+\|[1-9]\d{0,9}$/.test(config.app_id))
          throw new Error('企业微信 app_id 需为 CorpID|AgentID');
        corpTarget(config.account_id || '');
        if (config.other && !['app', 'plugin'].includes(config.other))
          throw new Error('企业微信客户端类型需为 app 或 plugin');
        const url = safeEndpoint(config.url || 'https://qyapi.weixin.qq.com');
        if (url.search) throw new Error('企业微信代理地址不能含查询参数');
        return { ...config, url: url.toString(), other: config.other || 'app' };
      }
      if (
        !/^[a-zA-Z0-9_-]+$/.test(config.account_id || '') ||
        !/^([a-z]{2}-[a-z0-9-]+)$/.test(config.other || '')
      )
        throw new Error('腾讯云需要策略 ID 和地域，例如 ap-guangzhou');
      return {
        app_id: config.app_id,
        secret: config.secret,
        account_id: config.account_id,
        other: config.other,
      };
    } catch (error) {
      throw new ApiError(error instanceof Error ? error.message : '渠道配置无效');
    }
  }
  if (type === 'group') {
    if (!Array.isArray(input.members) || !input.members.length || input.members.length > 10)
      throw new ApiError('群组需要 1–10 个子渠道');
    config.members = input.members.map((item) => {
      const member = record(item);
      return { channel: channelName(field(member, 'channel', 256)), to: field(member, 'to', 1024) };
    });
    if (
      new Set(config.members.map((m) => JSON.stringify([m.channel, m.to]))).size !==
      config.members.length
    )
      throw new ApiError('群组不能重复包含相同渠道和目标');
    return { members: config.members };
  }
  if (type === 'test') {
    const app_id = field(input, 'app_id', 128),
      template_id = field(input, 'template_id', 256);
    if (
      !/^[a-zA-Z0-9_-]+$/.test(app_id) ||
      !config.secret ||
      !/^[a-zA-Z0-9_-]+$/.test(config.secret) ||
      !/^[a-zA-Z0-9_-]+$/.test(template_id) ||
      !config.account_id ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(config.account_id)
    ) {
      throw new ApiError('微信测试号需要 AppID、AppSecret、模板 ID 和默认 OpenID');
    }
    return { app_id, secret: config.secret, template_id, account_id: config.account_id };
  }
  if (type === 'telegram') {
    if (!config.secret || !/^\d+:[a-zA-Z0-9_-]+$/.test(config.secret) || !config.account_id)
      throw new ApiError('Telegram 需要有效的 secret（Bot Token）和 account_id（Chat ID）');
    delete config.url;
  } else {
    if (type === 'bark') {
      config.url ||= 'https://api.day.app';
      if (!config.secret) throw new ApiError('Bark 需要 secret（Device Key）');
    }
    if (!config.url) throw new ApiError('该渠道需要 url');
    const url = safeEndpoint(config.url);
    if (
      type === 'discord' &&
      (!['discord.com', 'discordapp.com'].includes(url.hostname) ||
        !/^\/api(?:\/v\d+)?\/webhooks\/\d+\/.+/.test(url.pathname))
    )
      throw new ApiError('请填写 Discord 官方 Webhook URL');
    if (
      type === 'corp' &&
      (url.hostname !== 'qyapi.weixin.qq.com' ||
        url.pathname !== '/cgi-bin/webhook/send' ||
        !url.searchParams.get('key'))
    )
      throw new ApiError('请填写企业微信群机器人 Webhook URL');
    if (
      type === 'ding' &&
      (url.hostname !== 'oapi.dingtalk.com' ||
        url.pathname !== '/robot/send' ||
        !url.searchParams.get('access_token'))
    )
      throw new ApiError('请填写钉钉机器人 Webhook URL');
    if (
      type === 'lark' &&
      (!['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname) ||
        !url.pathname.startsWith('/open-apis/bot/v2/hook/'))
    )
      throw new ApiError('请填写飞书或 Lark 机器人 Webhook URL');
  }
  if (type === 'custom') {
    if (
      input.template === undefined ||
      input.template === null ||
      typeof input.template !== 'object'
    )
      throw new ApiError('custom.template 必须为 JSON 对象或数组');
    if (JSON.stringify(input.template).length > 8192) throw new ApiError('自定义模板太长');
    config.template = input.template;
  }
  return config;
}

export function publicChannel(channel: Channel): ChannelDetail {
  const { secret, url, ...config } = channel.config;
  return {
    name: channel.name,
    type: channel.type,
    enabled: channel.enabled,
    config,
    has_secret: !!secret,
    has_url: !!url,
    has_token: !!channel.tokenHash,
  };
}

export async function getChannel(env: AppEnv, name: string): Promise<Channel> {
  channelName(name);
  if (name === 'none') return { name, type: 'none', enabled: true, config: {}, tokenHash: null };
  const row = await env.DB.prepare('SELECT * FROM channels WHERE owner_id=? AND name = ?')
    .bind(ownerId(env), name)
    .first<ChannelRow>();
  if (!row) throw new ApiError('渠道不存在', 404);
  return {
    name: row.name,
    type: row.type,
    enabled: !!row.enabled,
    tokenHash: row.token_hash,
    fingerprint: await hashToken(row.config_json),
    config: JSON.parse(row.config_json) as ChannelConfig,
  };
}

export async function resolveTargets(
  env: AppEnv,
  channel: Channel,
  to: string,
): Promise<{ channel: string; to: string }[]> {
  if (!channel.enabled) throw new ApiError('渠道已禁用');
  if (channel.type !== 'group') return [{ channel: channel.name, to }];
  const members = channel.config.members ?? [];
  if (!members.length) throw new ApiError('群组没有子渠道');
  const override = to ? to.split('|') : null;
  if (override && override.length !== members.length)
    throw new ApiError('群组 to 数量必须与子渠道数量一致');
  const targets = [];
  for (const [index, member] of members.entries()) {
    const child = await getChannel(env, member.channel);
    if (!child.enabled || child.type === 'group')
      throw new ApiError('群组子渠道不能为群组或已禁用渠道');
    targets.push({ channel: child.name, to: override?.[index] ?? member.to ?? '' });
  }
  return targets;
}
