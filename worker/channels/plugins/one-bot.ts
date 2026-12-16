import { DeliveryError } from '../../errors';
import { safeEndpoint } from '../../security';
import { byteLimit, providerRequest } from '../http';
import type { ChannelPlugin } from '../plugin';

export function oneBotTarget(raw: string) {
  const m = /^(?:(user|group)_)?([1-9]\d{0,15})$/.exec(raw);
  if (!m || !Number.isSafeInteger(Number(m[2])))
    throw new DeliveryError('OneBot 接收人需为 QQ 号、user_QQ号 或 group_群号');
  return m[1] === 'group'
    ? { message_type: 'group', group_id: Number(m[2]) }
    : { message_type: 'private', user_id: Number(m[2]) };
}

/** OneBot v11 HTTP API (QQ bots such as NapCat or Lagrange). */
export const oneBot: ChannelPlugin = {
  validate(input, base) {
    const url = safeEndpoint(base.url || '');
    if (url.search) throw new Error('OneBot 服务器地址不能含查询参数');
    oneBotTarget(base.account_id || '');
    if (input.allow_cq !== undefined && typeof input.allow_cq !== 'boolean')
      throw new Error('allow_cq 必须为布尔值');
    return {
      url: url.toString(),
      secret: base.secret,
      account_id: base.account_id,
      allow_cq: input.allow_cq === true,
    };
  },
  async send({ config }, message) {
    const url = safeEndpoint(config.url!);
    url.pathname = url.pathname.replace(/\/$/, '') + '/send_msg';
    const text = message.content || message.description;
    byteLimit(text, 16384);
    const result = await providerRequest(
      url,
      {
        ...oneBotTarget(message.to || config.account_id || ''),
        message: text,
        auto_escape: !config.allow_cq,
      },
      config.secret ? { Authorization: `Bearer ${config.secret}` } : {},
    );
    if (result.status !== 'ok' || result.retcode !== 0)
      throw new DeliveryError(
        `OneBot 拒绝消息（${typeof result.retcode === 'number' ? result.retcode : '无结果码'}）；请检查机器人状态及接收人`,
      );
  },
};
