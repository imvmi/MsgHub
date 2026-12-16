import { DeliveryError } from '../../errors';
import { field } from '../../input';
import type { Channel, PushPayload } from '../../types';
import { byteLimit, providerRequest } from '../http';
import type { ChannelPlugin } from '../plugin';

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

/** Builds a TC3-HMAC-SHA256 signed SendCustomAlarmMsg request. */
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

/** 腾讯云可观测平台自定义告警 */
export const tencentAlarm: ChannelPlugin = {
  validate(input, base) {
    const app_id = field(input, 'app_id', 256),
      other = field(input, 'other', 128);
    if (!app_id || !base.secret) throw new Error('应用 ID 和密钥不能为空');
    if (!/^[a-zA-Z0-9_-]+$/.test(base.account_id || '') || !/^([a-z]{2}-[a-z0-9-]+)$/.test(other))
      throw new Error('腾讯云需要策略 ID 和地域，例如 ap-guangzhou');
    return { app_id, secret: base.secret, account_id: base.account_id, other };
  },
  async send(channel, message) {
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
  },
};
