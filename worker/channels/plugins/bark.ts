import { ApiError } from '../../errors';
import { safeEndpoint } from '../../security';
import { rejected, textFor, webhookPlugin, webhookUrl } from '../plugin';

export const bark = webhookPlugin({
  validate(_input, base) {
    base.url ||= 'https://api.day.app';
    if (!base.secret) throw new ApiError('Bark 需要 secret（Device Key）');
    return webhookUrl(base);
  },
  async request({ config }, message) {
    const url = safeEndpoint(config.url ?? '');
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${encodeURIComponent(config.secret ?? '')}`;
    return {
      url,
      body: {
        title: message.title,
        body: textFor(message),
        ...(message.url ? { url: message.url } : {}),
      },
    };
  },
  verify(data) {
    if (data?.code !== 200) throw rejected('bark');
  },
});
