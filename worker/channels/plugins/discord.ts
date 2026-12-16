import { DeliveryError } from '../../errors';
import { safeEndpoint } from '../../security';
import { checkLength, mentionTargets, textFor, webhookPlugin, webhookUrl } from '../plugin';

export const discord = webhookPlugin({
  validate: (_input, base) =>
    webhookUrl(
      base,
      (url) =>
        ['discord.com', 'discordapp.com'].includes(url.hostname) &&
        /^\/api(?:\/v\d+)?\/webhooks\/\d+\/.+/.test(url.pathname),
      '请填写 Discord 官方 Webhook URL',
    ),
  async request({ config }, message) {
    const users = mentionTargets(message.to, true);
    const prefix = message.to === '@all' ? '@everyone ' : users.map((id) => `<@${id}> `).join('');
    const text = prefix + textFor(message);
    checkLength(text, 2000);
    const url = safeEndpoint(config.url ?? '');
    url.searchParams.set('wait', 'true');
    return {
      url,
      body: {
        content: text,
        allowed_mentions: { parse: message.to === '@all' ? ['everyone'] : [], users },
      },
    };
  },
  verify(data) {
    // 204 (no body) is a valid acknowledgement.
    if (data && typeof data.id !== 'string') throw new DeliveryError('Discord 未返回消息 ID');
  },
});
