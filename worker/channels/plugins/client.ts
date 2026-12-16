import { DeliveryError } from '../../errors';
import { ownerId } from '../../identity';
import { requireEnv, type ChannelPlugin } from '../plugin';

/** WebSocket clients connected to the ClientHub Durable Object for this channel. */
export const client: ChannelPlugin = {
  validate(_input, base) {
    if (!base.secret || base.secret.length < 32) throw new Error('WebSocket 连接密钥至少 32 字符');
    return { secret: base.secret };
  },
  async send(channel, message, context) {
    const env = requireEnv(context, 'WebSocket ');
    const sent = await env.CLIENTS.getByName(JSON.stringify([ownerId(env), channel.name])).publish(
      message,
      context.deliveryId || crypto.randomUUID(),
      context.messageId,
    );
    if (!sent) throw new DeliveryError('客户端未连接或连接已失效，请重新连接', true, 30);
  },
};
