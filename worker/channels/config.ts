import { ownerId } from '../identity';
import { ApiError } from '../errors';
import { hashToken } from '../security';
import type { AppEnv, Channel, ChannelConfig, ChannelRow } from '../types';
import { isSecretHeader, type ChannelDetail } from '../../shared/api';

export function channelName(value: string): string {
  if (!value || Array.from(value).length > 64) throw new ApiError('渠道名称需为 1–64 个字符');
  return value;
}

export function publicChannel(channel: Channel): ChannelDetail {
  const { secret, url, ...config } = channel.config;
  if (config.headers)
    config.headers = config.headers.map((header) =>
      isSecretHeader(header.name) ? { name: header.name, value: '' } : header,
    );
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
