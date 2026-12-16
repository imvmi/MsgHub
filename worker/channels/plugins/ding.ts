import { hmacBase64, safeEndpoint } from '../../security';
import {
  checkLength,
  isMarkdown,
  mentionTargets,
  rejected,
  textFor,
  webhookPlugin,
  webhookUrl,
} from '../plugin';

/** 钉钉群机器人 */
export const ding = webhookPlugin({
  validate: (_input, base) =>
    webhookUrl(
      base,
      (url) =>
        url.hostname === 'oapi.dingtalk.com' &&
        url.pathname === '/robot/send' &&
        !!url.searchParams.get('access_token'),
      '请填写钉钉机器人 Webhook URL',
    ),
  async request({ config }, message) {
    const text = textFor(message);
    checkLength(text, 20000, true);
    const url = safeEndpoint(config.url ?? '');
    if (config.secret) {
      const timestamp = Date.now().toString();
      url.searchParams.set('timestamp', timestamp);
      url.searchParams.set(
        'sign',
        await hmacBase64(config.secret, `${timestamp}\n${config.secret}`),
      );
    }
    return {
      url,
      body: {
        ...(isMarkdown(message)
          ? { msgtype: 'markdown', markdown: { title: message.title, text } }
          : { msgtype: 'text', text: { content: text } }),
        at: { isAtAll: message.to === '@all', atUserIds: mentionTargets(message.to) },
      },
    };
  },
  verify(data) {
    if (data?.errcode !== 0) throw rejected('ding');
  },
});
